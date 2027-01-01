/* Finance: proformas, sales invoices, payments, persons */
"use strict";

const round2 = (n) => Math.round((num(n) + Number.EPSILON) * 100) / 100;

PAGES.finance = async () => {
  const canFinance = canAny(["finance.view", "finance.manage"]);
  const canPersons = can("persons.manage");
  const tabs = [];
  if (canFinance) tabs.push(["proformas", "پیش‌فاکتورها"], ["sales", "فاکتورهای فروش"], ["payments", "دریافت‌ها و پرداخت‌ها"]);
  if (canPersons) tabs.push(["persons", "اشخاص (بازاریاب/تأمین‌کننده/پیمانکار)"]);
  if (!tabs.some(([k]) => k === state.financeTab)) state.financeTab = tabs.length ? tabs[0][0] : "proformas";
  let html = `<div class="page-heading"><div><h3>امور مالی</h3><p>پیش‌فاکتور، فاکتور فروش، دریافت و پرداخت (نقد/چک/کارت)، اشخاص و بازاریابان</p></div><div class="head-actions" id="financeActions"></div></div>
    ${tabsHtml(tabs.map(([k, l]) => ({ label: l, active: state.financeTab === k, attrs: `data-action="finance-tab" data-tab="${k}"` })))}
    <div id="financeBody"><div class="panel"><div class="muted">در حال بارگذاری...</div></div></div>`;
  setTimeout(async () => {
    const body = $("#financeBody");
    if (!body) return;
    try {
      if (state.financeTab === "proformas") await renderInvoiceList(body, "proforma");
      else if (state.financeTab === "sales") await renderInvoiceList(body, "sales");
      else if (state.financeTab === "payments") await renderPaymentsTab(body);
      else if (state.financeTab === "persons") await renderPersonsTab(body);
    } catch (e) { body.innerHTML = errorPanel(e); }
  }, 0);
  return html;
};
ACTIONS["finance-tab"] = (el) => { state.financeTab = el.dataset.tab; renderPage(); };

/* --------------------------------- Invoices --------------------------------- */
async function renderInvoiceList(body, docType) {
  const isSales = docType === "sales";
  const actions = $("#financeActions");
  if (actions) actions.innerHTML = `${can("finance.manage") ? `<button class="btn primary" data-action="new-invoice" data-type="${docType}">+ ${isSales ? "فاکتور فروش جدید" : "پیش‌فاکتور جدید"}</button>` : ""}<button class="btn ghost" data-action="export-excel" data-type="invoices" data-doc-type="${docType}">خروجی اکسل</button>`;
  const rows = await GET(`/api/invoices?docType=${docType}`);
  let html = `<div class="table-panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>شماره</th><th>مشتری</th><th>پروژه</th><th>تاریخ</th><th>جمع کل</th>${isSales ? "<th>دریافتی</th><th>مانده</th>" : ""}<th>وضعیت</th><th>ثبت‌کننده</th><th>عملیات</th></tr></thead><tbody>`;
  if (!rows.length) html += emptyRow(isSales ? 10 : 8, isSales ? "فاکتور فروشی ثبت نشده است." : "پیش‌فاکتوری ثبت نشده است.");
  for (const i of rows) {
    html += `<tr>
      <td><b>${esc(i.number || "—")}</b>${i.source_invoice_id ? `<br><small class="muted">از پیش‌فاکتور</small>` : ""}</td>
      <td class="wrap">${esc(i.customer_name)}</td><td>${esc(i.project_title || "—")}</td><td>${faDate(i.invoice_date)}</td>
      <td><b>${money(i.total)}</b></td>
      ${isSales ? `<td class="balance-positive">${money(i.paid_total)}</td><td class="${i.remaining > 0 ? "balance-negative" : "balance-positive"}">${money(i.remaining)}</td>` : ""}
      <td>${invoiceStatusPill(i.status)}</td><td>${esc(i.created_by_name || "—")}</td>
      <td><button class="btn sm ghost" data-action="open-invoice" data-id="${i.id}">مشاهده</button></td></tr>`;
  }
  html += `</tbody></table></div></div>`;
  body.innerHTML = html;
}

ACTIONS["new-invoice"] = (el) => openInvoiceForm({ docType: el.dataset.type });
ACTIONS["open-invoice"] = (el) => openInvoiceDetail(Number(el.dataset.id));

function invoiceItemRowHtml(it = {}) {
  return `<div class="item-row">
    <select class="it-product"><option value="">— بدون کالا (شرح آزاد) —</option></select>
    <input class="it-qty" type="number" step="0.001" min="0.001" placeholder="تعداد" value="${it.quantity ?? 1}">
    <input class="it-price" type="number" step="0.01" min="0" placeholder="قیمت واحد" value="${it.unitPrice ?? ""}">
    <input class="it-disc" type="number" step="0.01" min="0" placeholder="تخفیف ردیف" value="${it.discount ?? 0}">
    <button type="button" class="btn sm danger it-remove">حذف</button>
    <input class="it-desc" type="text" maxlength="300" placeholder="شرح کالا یا خدمت" value="${esc(it.description || "")}" style="grid-column:1/-1">
    <div class="line-total" style="grid-column:1/-1;text-align:left">مبلغ ردیف: <b class="it-total">۰</b> تومان</div>
  </div>`;
}

async function openInvoiceForm({ docType, existing = null, presetCustomerId = null }) {
  const invoice = existing ? existing.invoice : null;
  const type = invoice ? invoice.doc_type : docType;
  const isSales = type === "sales";
  let customers = [], projects = [], products = [];
  try {
    [customers, projects, products] = await Promise.all([
      lookup("customers", true).catch(() => []), lookup("projects", true).catch(() => []), lookup("products", true).catch(() => [])
    ]);
  } catch (_) { /* ignore */ }
  const customerId = invoice ? invoice.customer_id : presetCustomerId;
  const items = existing && existing.items && existing.items.length ? existing.items : [{}];
  const html = `<div class="form-grid three">
      <label class="field">مشتری *<select name="customerId" id="invCustomer" required>${optionsFrom(customers, "id", "full_name", customerId, "انتخاب مشتری")}</select></label>
      <label class="field">پروژه مرتبط (اختیاری)<select name="projectId" id="invProject">${opt("", "بدون پروژه", invoice ? invoice.project_id || "" : "")}${projects.map((p) => opt(p.id, `${p.title}${p.code ? ` (${p.code})` : ""}`, invoice ? invoice.project_id : "")).join("")}</select></label>
      <label class="field">تاریخ فاکتور (شمسی) *${jInput("invoiceDate", invoice ? invoice.invoice_date : todayStr(), "required")}</label>
      <label class="field">تخفیف کل فاکتور (تومان)<input type="number" step="0.01" min="0" name="discount" id="invDiscount" value="${invoice ? invoice.discount : 0}"></label>
      <label class="field" style="grid-column:span 2">توضیحات<input type="text" name="notes" maxlength="500" value="${esc(invoice ? invoice.notes || "" : "")}"></label>
    </div>
    <div class="panel-head" style="margin-top:16px"><h4>اقلام فاکتور</h4><button type="button" class="btn sm ghost" id="addItemBtn">+ افزودن ردیف</button></div>
    <div id="itemsBox">${items.map(invoiceItemRowHtml).join("")}</div>
    <div class="alert info" style="margin-top:8px" id="invTotals"></div>
    ${!invoice && isSales ? `<label class="field" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="draftOnly" style="width:auto"> فقط ذخیره پیش‌نویس (بدون صدور، بدون اثر انبار و بدهی)</label>` : ""}
    <div class="alert warn" style="margin-top:8px">${isSales ? "صدور فاکتور فروش: کالاهای دارای محصول از انبار خارج می‌شوند (موجودی منفی مجاز است) و مبلغ فاکتور به بدهی مشتری اضافه می‌شود." : "پیش‌فاکتور هیچ اثری بر انبار و بدهی مشتری ندارد و پس از تبدیل به فاکتور فروش، فاکتور جدید صادر می‌شود."}</div>`;

  const fillProducts = (row, selectedId) => {
    const sel = row.querySelector(".it-product");
    sel.innerHTML = `<option value="">— بدون کالا (شرح آزاد) —</option>` + products.map((p) => `<option value="${p.id}" ${Number(selectedId) === Number(p.id) ? "selected" : ""}>${esc(p.name)}${p.sku ? ` (${esc(p.sku)})` : ""} — ${p.product_type === "service" ? "خدمت" : "کالا"}</option>`).join("");
  };
  openModal({
    title: invoice ? `ویرایش ${LABELS.docType[type]}: ${invoice.number || ""}` : (isSales ? "ثبت فاکتور فروش جدید" : "ثبت پیش‌فاکتور جدید"),
    wide: true, html, submitText: invoice ? "ذخیره تغییرات" : (isSales ? "ثبت فاکتور" : "ذخیره پیش‌فاکتور"),
    onMount(form) {
      const box = form.querySelector("#itemsBox");
      const recalc = () => {
        let subtotal = 0, lineDisc = 0;
        $$(".item-row", box).forEach((row) => {
          const q = num(row.querySelector(".it-qty").value), p = num(row.querySelector(".it-price").value), d = num(row.querySelector(".it-disc").value);
          const line = round2(q * p - d);
          subtotal += q * p; lineDisc += d;
          row.querySelector(".it-total").textContent = fmt(Math.max(0, line));
        });
        const invDisc = num(form.querySelector("#invDiscount").value);
        const total = round2(subtotal - lineDisc - invDisc);
        form.querySelector("#invTotals").innerHTML = `جمع اقلام: <b>${money(subtotal)}</b> • تخفیف ردیف‌ها: <b>${money(lineDisc)}</b> • تخفیف کل: <b>${money(invDisc)}</b> • <b>مبلغ قابل پرداخت: ${money(Math.max(0, total))}</b>`;
        return { subtotal: round2(subtotal), lineDisc: round2(lineDisc), total };
      };
      const bindRow = (row) => {
        row.querySelector(".it-product").addEventListener("change", (e) => {
          const pr = products.find((p) => Number(p.id) === Number(e.target.value));
          if (pr) {
            row.querySelector(".it-desc").value = pr.name;
            row.querySelector(".it-price").value = pr.sale_price;
          }
          recalc();
        });
        row.querySelector(".it-remove").addEventListener("click", () => {
          if ($$(".item-row", box).length <= 1) return toast("فاکتور باید حداقل یک ردیف داشته باشد.", "error");
          row.remove(); recalc();
        });
        $$("input", row).forEach((inp) => inp.addEventListener("input", recalc));
      };
      const addRow = (it) => {
        const wrap = document.createElement("div");
        wrap.innerHTML = invoiceItemRowHtml(it || {});
        const row = wrap.firstElementChild;
        box.appendChild(row);
        fillProducts(row, it && (it.product_id || it.productId));
        bindRow(row);
        recalc();
        return row;
      };
      box.innerHTML = "";
      const initialItems = existing && existing.items && existing.items.length ? existing.items.map((it) => ({ productId: it.product_id, description: it.description, quantity: it.quantity, unitPrice: it.unit_price, discount: it.discount })) : [{}];
      initialItems.forEach((it) => addRow(it));
      form.querySelector("#addItemBtn").addEventListener("click", () => addRow({}));
      form.querySelector("#invDiscount").addEventListener("input", recalc);

      const customerSel = form.querySelector("#invCustomer");
      const projectSel = form.querySelector("#invProject");
      const loadProjects = async (selected) => {
        const cid = customerSel.value;
        projectSel.innerHTML = opt("", "بدون پروژه", selected || "");
        if (!cid) return;
        try {
          const list = await GET(`/api/lookups/projects?customerId=${encodeURIComponent(cid)}`);
          projectSel.innerHTML = opt("", "بدون پروژه", selected || "") + list.map((p) => opt(p.id, `${p.title}${p.code ? ` (${p.code})` : ""}`, selected)).join("");
        } catch (_) { /* keep empty */ }
      };
      customerSel.addEventListener("change", () => loadProjects(invoice ? invoice.project_id : null));
      if (presetCustomerId) loadProjects(invoice ? invoice.project_id : null);
      recalc();
    },
    async onSubmit(fd, form) {
      const rows = $$(".item-row", form);
      const itemsPayload = rows.map((row) => ({
        productId: row.querySelector(".it-product").value ? Number(row.querySelector(".it-product").value) : null,
        description: row.querySelector(".it-desc").value.trim(),
        quantity: Number(row.querySelector(".it-qty").value),
        unitPrice: Number(row.querySelector(".it-price").value || 0),
        discount: Number(row.querySelector(".it-disc").value || 0)
      }));
      const payload = {
        docType: type, customerId: Number(fd.get("customerId")),
        projectId: fd.get("projectId") ? Number(fd.get("projectId")) : null,
        invoiceDate: fd.get("invoiceDate"), discount: Number(fd.get("discount") || 0),
        notes: fd.get("notes"), items: itemsPayload
      };
      if (invoice) {
        await PUT(`/api/invoices/${invoice.id}`, payload);
        closeModal(); toast("فاکتور ویرایش شد."); renderPage(); openInvoiceDetail(invoice.id);
      } else {
        if (isSales) payload.status = fd.get("draftOnly") ? "draft" : "issued";
        const res = await POST("/api/invoices", payload);
        closeModal();
        toast(isSales ? (fd.get("draftOnly") ? "فاکتور فروش به‌صورت پیش‌نویس ذخیره شد." : "فاکتور فروش صادر شد.") : "پیش‌فاکتور ثبت شد.");
        state.financeTab = isSales ? "sales" : "proformas";
        if (state.page !== "finance") navigate("finance"); else renderPage();
        openInvoiceDetail(res.id);
      }
    }
  });
}

async function openInvoiceDetail(id) {
  let data;
  try { data = await GET(`/api/invoices/${id}`); } catch (e) { toast(e.message, "error"); return; }
  const inv = data.invoice;
  const isSales = inv.doc_type === "sales";
  const canManage = can("finance.manage");
  const editable = canManage && ((isSales && inv.status === "draft") || (!isSales && ["draft", "issued"].includes(inv.status)));
  const canIssue = canManage && isSales && inv.status === "draft";
  const canConvert = canManage && !isSales && ["draft", "issued"].includes(inv.status);
  const canCancel = canManage && (inv.status === "draft" || (inv.status === "issued" && (isSales || !isSales)) || (inv.status === "issued" && !isSales));

  const html = `
    <div class="hero"><div><h3>${esc(LABELS.docType[inv.doc_type])} ${esc(inv.number || "")} ${invoiceStatusPill(inv.status)}</h3>
      <div class="muted">${esc(inv.customer_name)} • ${faDate(inv.invoice_date)}${inv.project_title ? ` • پروژه: ${esc(inv.project_title)}` : ""}${inv.source_number ? ` • تبدیل‌شده از ${esc(inv.source_number)}` : ""}</div></div>
      <div class="head-actions">
        ${editable ? `<button class="btn ghost" data-inv-edit>ویرایش</button>` : ""}
        ${canIssue ? `<button class="btn primary" data-inv-issue>صدور فاکتور</button>` : ""}
        ${canConvert ? `<button class="btn primary" data-inv-convert>تبدیل به فاکتور فروش</button>` : ""}
        ${canManage && isSales && inv.status === "issued" ? `<button class="btn primary" data-inv-pay>ثبت دریافت</button>` : ""}
        ${canCancel && !(inv.doc_type === "proforma" && inv.status === "converted") ? `<button class="btn danger" data-inv-cancel>ابطال</button>` : ""}
      </div></div>
    <div class="kv" style="margin-bottom:14px">
      <div><b>مشتری</b>${esc(inv.customer_name)}</div>
      <div><b>پروژه</b>${esc(inv.project_title || "—")}</div>
      <div><b>تاریخ</b>${faDate(inv.invoice_date)}</div>
      <div><b>ثبت‌کننده</b>${esc(inv.created_by_name || "—")}</div>
      <div><b>توضیحات</b>${esc(inv.notes || "—")}</div>
      <div><b>جمع کل / دریافتی / مانده</b>${money(inv.total)} / ${money(inv.paid_total)} / <b>${money(inv.remaining)}</b></div>
    </div>
    <div class="table-wrap" style="margin-bottom:14px"><table class="data-table"><thead><tr><th>#</th><th>کالا / شرح</th><th>تعداد</th><th>قیمت واحد</th><th>تخفیف</th><th>مبلغ ردیف</th></tr></thead><tbody>
      ${data.items.map((it, idx) => `<tr><td>${faDigits(idx + 1)}</td><td class="wrap">${esc(it.description)}${it.product_id ? ` ${pill("کالا/خدمت", "info")}` : ""}</td><td>${fmt(it.quantity)}</td><td>${money(it.unit_price)}</td><td>${money(it.discount)}</td><td><b>${money(it.line_total)}</b></td></tr>`).join("")}
    </tbody></table></div>
    <div class="alert info">جمع اقلام: ${money(inv.subtotal)} • تخفیف کل: ${money(inv.discount)} • <b>مبلغ نهایی: ${money(inv.total)}</b></div>
    ${isSales ? `<div class="panel-head"><h4>دریافت‌های مرتبط با این فاکتور</h4></div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>تاریخ</th><th>روش</th><th>مبلغ</th><th>توضیحات</th><th>وضعیت</th></tr></thead><tbody>
      ${data.payments.length ? data.payments.map((p) => `<tr><td>${faDate(p.payment_date)}</td><td>${esc(LABELS.method[p.method] || p.method)}</td><td>${money(p.amount)}</td><td class="wrap">${esc(p.description || "—")}</td><td>${p.voided_at || (p.method === "cheque" && p.cheque_status === "returned") ? pill("بی‌اثر / ابطال‌شده", "bad") : pill(LABELS.chequeStatus[p.cheque_status] || "معتبر", "good")}</td></tr>`).join("") : emptyRow(5, "دریافتی برای این فاکتور ثبت نشده است.")}
      </tbody></table></div>` : ""}`;

  openModal({
    title: `${LABELS.docType[inv.doc_type]} ${inv.number || ""}`, wide: true, html,
    onMount(form) {
      const editBtn = form.querySelector("[data-inv-edit]");
      if (editBtn) editBtn.addEventListener("click", () => openInvoiceForm({ docType: inv.doc_type, existing: data }));
      const issueBtn = form.querySelector("[data-inv-issue]");
      if (issueBtn) issueBtn.addEventListener("click", async () => {
        if (!confirm("فاکتور صادر شود؟ با صدور، کالاها از انبار خارج و مبلغ به بدهی مشتری اضافه می‌شود.")) return;
        try { await POST(`/api/invoices/${id}/issue`); toast("فاکتور صادر شد."); await renderPage(); openInvoiceDetail(id); }
        catch (e) { toast(e.message, "error"); }
      });
      const convertBtn = form.querySelector("[data-inv-convert]");
      if (convertBtn) convertBtn.addEventListener("click", async () => {
        if (!confirm("پیش‌فاکتور به فاکتور فروش تبدیل شود؟ فاکتور فروش صادرشده با همین اقلام ایجاد و پیش‌فاکتور «تبدیل‌شده» می‌شود.")) return;
        try {
          const res = await POST(`/api/invoices/${id}/convert`, {});
          closeModal(); toast(`فاکتور فروش ${res.number} صادر شد.`);
          state.financeTab = "sales"; await renderPage(); openInvoiceDetail(res.id);
        } catch (e) { toast(e.message, "error"); }
      });
      const cancelBtn = form.querySelector("[data-inv-cancel]");
      if (cancelBtn) cancelBtn.addEventListener("click", async () => {
        if (!confirm("این سند ابطال شود؟ در صورت ابطال فاکتور فروش صادرشده، اثر انبار معکوس و بدهی مشتری حذف می‌شود (سند برای حسابرسی باقی می‌ماند).")) return;
        try { await POST(`/api/invoices/${id}/cancel`); toast("سند ابطال شد."); await renderPage(); openInvoiceDetail(id); }
        catch (e) { toast(e.message, "error"); }
      });
      const payBtn = form.querySelector("[data-inv-pay]");
      if (payBtn) payBtn.addEventListener("click", () => { closeModal(); openPaymentForm("in", { customerId: inv.customer_id, invoiceId: inv.id, projectId: inv.project_id || "" }); });
    }
  });
}

/* --------------------------------- Payments --------------------------------- */
async function renderPaymentsTab(body) {
  const actions = $("#financeActions");
  const canManage = can("finance.manage");
  const f = state.paymentFilters;
  if (actions) actions.innerHTML = `${canManage ? `<button class="btn primary" data-action="new-payment" data-dir="in">+ ثبت دریافت</button><button class="btn ghost" data-action="new-payment" data-dir="out">+ ثبت پرداخت</button>` : ""}<button class="btn ghost" data-action="export-excel" data-type="payments" data-direction="${esc(f.direction)}" data-category-id="${esc(f.categoryId)}" data-account-id="${esc(f.accountId)}" data-from="${esc(f.from)}" data-to="${esc(f.to)}">خروجی اکسل</button>${canManage ? `<button class="btn ghost" data-action="manage-accounts">حساب‌ها</button><button class="btn ghost" data-action="manage-payment-categories">دسته‌بندی‌ها</button>` : ""}`;
  const qs = new URLSearchParams();
  if (f.direction) qs.set("direction", f.direction);
  if (f.categoryId) qs.set("categoryId", f.categoryId);
  if (f.accountId) qs.set("accountId", f.accountId);
  if (f.from) qs.set("from", f.from);
  if (f.to) qs.set("to", f.to);
  const [rows, stats, categories, accounts] = await Promise.all([
    GET(`/api/payments?${qs.toString()}`),
    GET("/api/payments/stats").catch(() => null),
    GET("/api/payment-categories").catch(() => []),
    GET("/api/accounts").catch(() => [])
  ]);
  let html = "";
  if (stats) {
    html += `<div class="mini-stats">
      <div class="mini-stat"><small>کل دریافت‌های معتبر (وصول‌شده)</small><b class="balance-positive">${money(stats.receivedTotal)}</b></div>
      <div class="mini-stat"><small>کل پرداخت‌های معتبر</small><b>${money(stats.paidTotal)}</b></div>
      <div class="mini-stat"><small>خالص جریان نقدی</small>${balanceHtml(stats.netCash)}</div>
      <div class="mini-stat"><small>چک‌های در انتظار وصول (دریافتی ${faDigits(stats.pendingChequeInCount)} فقره / پرداختی ${faDigits(stats.pendingChequeOutCount)} فقره)</small><b class="sm" style="font-size:12px">${money(stats.pendingChequeIn)} / ${money(stats.pendingChequeOut)}</b></div>
    </div>`;
  }
  html += `<form class="toolbar" id="payFilterForm">
      <select name="direction">${opt("", "همه اسناد (دریافت و پرداخت)", f.direction)}${opt("in", "فقط دریافت‌ها", f.direction)}${opt("out", "فقط پرداخت‌ها", f.direction)}</select>
      <select name="categoryId">${opt("", "همه دسته‌بندی‌ها", f.categoryId)}${categories.map((c) => opt(c.id, c.title, f.categoryId)).join("")}</select>
      <select name="accountId">${opt("", "همه حساب‌ها", f.accountId)}${accounts.map((a) => opt(a.id, `${a.title} — ${LABELS.accountType[a.account_type] || a.account_type}`, f.accountId)).join("")}</select>
      <label class="muted">از تاریخ</label>${jInput("from", f.from, 'style="width:118px"')}
      <label class="muted">تا تاریخ</label>${jInput("to", f.to, 'style="width:118px"')}
      <button class="btn primary sm" type="submit">اعمال فیلتر</button>
      <button class="btn ghost sm" type="button" id="payFilterClear">حذف فیلتر</button>
    </form>
    <div class="alert info">چک برگشتی و اسناد ابطال‌شده در مانده حساب و سود پروژه لحاظ نمی‌شوند. منفی قرمز یعنی ما به طرف حساب بدهکاریم.</div>
    <div class="table-panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>تاریخ</th><th>نوع</th><th>طرف حساب</th><th>پروژه</th><th>فاکتور</th><th>روش</th><th>دسته‌بندی</th><th>حساب</th><th>مبلغ</th><th>وضعیت چک</th><th>توضیحات</th><th>ثبت‌کننده</th><th>پیوست</th>${canManage ? "<th>عملیات</th>" : ""}</tr></thead><tbody>`;
  if (!rows.length) html += emptyRow(canManage ? 14 : 13, "سند مالی ثبت نشده است.");
  for (const p of rows) {
    const voided = Boolean(p.voided_at);
    html += `<tr>
      <td>${faDate(p.payment_date)}</td>
      <td>${p.direction === "in" ? pill("دریافت", "good") : pill("پرداخت", "bad")}</td>
      <td class="wrap">${esc(p.direction === "in" ? p.customer_name || "—" : p.person_name || "—")}</td>
      <td>${esc(p.project_title || "—")}</td><td>${esc(p.invoice_number || "—")}</td>
      <td>${esc(LABELS.method[p.method] || p.method)}${p.method === "cheque" ? `<br><small class="muted">چک ${esc(p.cheque_number || "")} • سررسید ${faDate(p.cheque_due_date)}</small>` : ""}</td>
      <td>${esc(p.category_title || "—")}</td><td>${esc(p.account_title || "—")}</td>
      <td><b>${p.direction === "out" ? `−${money(p.amount)}` : money(p.amount)}</b>${voided ? ` ${pill("ابطال‌شده", "bad")}` : ""}</td>
      <td>${p.method === "cheque" ? (canManage && !voided ? `<select data-change="cheque-status" data-id="${p.id}">${opt("pending", "در انتظار وصول", p.cheque_status)}${opt("cashed", "وصول‌شده", p.cheque_status)}${opt("returned", "برگشتی", p.cheque_status)}</select>` : pill(LABELS.chequeStatus[p.cheque_status] || "—", LABELS.chequeClass[p.cheque_status])) : "—"}</td>
      <td class="wrap">${esc(p.description || "—")}${voided ? `<br><small class="muted">ابطال توسط ${esc(p.voided_by_name || "—")}</small>` : ""}</td>
      <td>${esc(p.created_by_name || "—")}</td>
      <td><button class="btn sm ghost" data-action="payment-attachments" data-id="${p.id}">پیوست</button></td>
      ${canManage ? `<td>${!voided ? `<button class="btn sm danger" data-action="void-payment" data-id="${p.id}">ابطال سند</button>` : "—"}</td>` : ""}</tr>`;
  }
  html += `</tbody></table></div></div>`;
  body.innerHTML = html;
  const pf = $("#payFilterForm");
  if (pf) pf.addEventListener("submit", (e) => {
    e.preventDefault();
    try {
      const fd = formDataWithDates(pf);
      state.paymentFilters = {
        direction: String(fd.get("direction") || ""), categoryId: String(fd.get("categoryId") || ""),
        accountId: String(fd.get("accountId") || ""), from: String(fd.get("from") || ""), to: String(fd.get("to") || "")
      };
      renderPage();
    } catch (err) { toast(err.message, "error"); }
  });
  const clr = $("#payFilterClear");
  if (clr) clr.addEventListener("click", () => { state.paymentFilters = { direction: "", categoryId: "", accountId: "", from: "", to: "" }; renderPage(); });
}

/* ------------------------- accounts & payment categories ------------------------- */
ACTIONS["manage-accounts"] = () => openAccountsModal();
async function openAccountsModal() {
  let list = [];
  try { list = await GET("/api/accounts"); } catch (e) { return toast(e.message, "error"); }
  const html = `<div class="alert info">حساب‌ها (صندوق، حساب بانکی، کارت‌خوان) برای تفکیک محل دریافت و پرداخت وجه استفاده می‌شوند.</div>
    <div class="toolbar"><input type="text" id="newAccountTitle" placeholder="عنوان حساب جدید (مثلاً: حساب بانک ملت)" style="flex:1" maxlength="120">
      <select id="newAccountType">${Object.entries(LABELS.accountType).map(([k, v]) => opt(k, v, "bank")).join("")}</select>
      <button type="button" class="btn primary" id="addAccountBtn">افزودن حساب</button></div>
    <div>${list.length ? list.map((a) => `<div class="list-line"><span><b>${esc(a.title)}</b> ${pill(LABELS.accountType[a.account_type] || a.account_type, "info")} ${Number(a.is_active) ? "" : pill("غیرفعال")}</span></div>`).join("") : `<div class="muted">حسابی ثبت نشده است.</div>`}</div>`;
  openModal({
    title: "مدیریت حساب‌های مالی", html,
    onMount(form) {
      const add = async () => {
        const title = form.querySelector("#newAccountTitle").value.trim();
        if (!title) return toast("عنوان حساب را وارد کنید.", "error");
        try { await POST("/api/accounts", { title, accountType: form.querySelector("#newAccountType").value }); toast("حساب ثبت شد."); await openAccountsModal(); }
        catch (e) { toast(e.message, "error"); }
      };
      form.querySelector("#addAccountBtn").addEventListener("click", add);
      form.querySelector("#newAccountTitle").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
    }
  });
}
ACTIONS["manage-payment-categories"] = () => openPaymentCategoriesModal();
async function openPaymentCategoriesModal() {
  let list = [];
  try { list = await GET("/api/payment-categories"); } catch (e) { return toast(e.message, "error"); }
  const html = `<div class="alert info">دسته‌بندی‌ها برای گزارش‌گیری از نوع دریافت‌ها و پرداخت‌ها (مثلاً خرید کالا، دستمزد پیمانکار، فروش و خدمات) استفاده می‌شوند.</div>
    <div class="toolbar"><input type="text" id="newCatTitle" placeholder="عنوان دسته‌بندی جدید" style="flex:1" maxlength="120">
      <select id="newCatDir">${Object.entries(LABELS.categoryDirection).map(([k, v]) => opt(k, v, "both")).join("")}</select>
      <button type="button" class="btn primary" id="addCatBtn">افزودن دسته‌بندی</button></div>
    <div>${list.length ? list.map((c) => `<div class="list-line"><span><b>${esc(c.title)}</b> ${pill(LABELS.categoryDirection[c.direction] || c.direction, "info")} ${Number(c.is_active) ? "" : pill("غیرفعال")}</span></div>`).join("") : `<div class="muted">دسته‌بندی‌ای ثبت نشده است.</div>`}</div>`;
  openModal({
    title: "مدیریت دسته‌بندی‌های دریافت و پرداخت", html,
    onMount(form) {
      const add = async () => {
        const title = form.querySelector("#newCatTitle").value.trim();
        if (!title) return toast("عنوان دسته‌بندی را وارد کنید.", "error");
        try { await POST("/api/payment-categories", { title, direction: form.querySelector("#newCatDir").value }); toast("دسته‌بندی ثبت شد."); await openPaymentCategoriesModal(); }
        catch (e) { toast(e.message, "error"); }
      };
      form.querySelector("#addCatBtn").addEventListener("click", add);
      form.querySelector("#newCatTitle").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
    }
  });
}

ACTIONS["cheque-status"] = async (el) => {
  const status = el.value;
  try { await PATCH(`/api/payments/${el.dataset.id}/cheque`, { chequeStatus: status }); toast("وضعیت چک به‌روزرسانی شد."); renderPage(); if (state.page === "projects" && state.projectDetail) { /* refreshed via renderPage */ } }
  catch (e) { toast(e.message, "error"); renderPage(); }
};
ACTIONS["void-payment"] = async (el) => {
  if (!confirm("این سند مالی ابطال شود؟ سند برای حسابرسی باقی می‌ماند ولی از مانده حساب و سود پروژه حذف می‌شود.")) return;
  try { await POST(`/api/payments/${el.dataset.id}/void`); toast("سند مالی ابطال شد."); renderPage(); }
  catch (e) { toast(e.message, "error"); }
};
ACTIONS["new-payment"] = (el) => openPaymentForm(el.dataset.dir || "in");

ACTIONS["payment-attachments"] = (el) => openPaymentAttachments(Number(el.dataset.id));
async function openPaymentAttachments(id) {
  let list = [];
  try { list = await GET(`/api/attachments?scope=payment&refId=${id}`); } catch (e) { return toast(e.message || "خطا در دریافت پیوست‌ها", "error"); }
  const rows = (list || []).map((a) => `<div class="panel" style="padding:8px 14px;box-shadow:none;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:10px">
      <span>${esc(a.filename)} <small class="muted">(${faDigits(Math.round((a.size_bytes || 0) / 1024))} کیلوبایت)</small></span>
      <a class="btn sm ghost" href="/api/attachments/${a.id}" target="_blank" rel="noopener">دانلود</a>
    </div>`).join("");
  openModal({ title: "پیوست‌های سند مالی", html: rows || `<div class="muted">پیوستی ثبت نشده است.</div>` });
}

async function openPaymentForm(direction, preset = {}) {
  let customers = [], persons = [], projects = [], invoices = [], categories = [], accounts = [];
  try {
    [customers, persons, projects, invoices, categories, accounts] = await Promise.all([
      lookup("customers", true).catch(() => []),
      GET("/api/lookups/persons").catch(() => []),
      lookup("projects", true).catch(() => []),
      GET("/api/lookups/invoices").catch(() => []),
      GET("/api/payment-categories").catch(() => []),
      GET("/api/accounts").catch(() => [])
    ]);
  } catch (_) { /* ignore */ }
  const activeCategories = categories.filter((c) => Number(c.is_active));
  const activeAccounts = accounts.filter((a) => Number(a.is_active));
  const html = `<div class="form-grid">
      <label class="field">نوع سند<select name="direction" id="payDirection">${opt("in", "دریافت از مشتری", direction)}${opt("out", "پرداخت به شخص (پیمانکار/تأمین‌کننده)", direction)}</select></label>
      <label class="field">تاریخ سند (شمسی) *${jInput("paymentDate", todayStr(), "required")}</label>
      <label class="field" id="payCustomerField">مشتری *<select name="customerId" id="payCustomer">${optionsFrom(customers, "id", "full_name", preset.customerId || "", "انتخاب مشتری")}</select></label>
      <label class="field hidden" id="payPersonField">شخص (پیمانکار/تأمین‌کننده) *<select name="personId" id="payPerson">${opt("", "انتخاب شخص", "")}${persons.map((p) => { const roles = [p.is_contractor ? "پیمانکار" : "", p.is_supplier ? "تأمین‌کننده" : "", p.is_marketer ? "بازاریاب" : ""].filter(Boolean).join("، "); return opt(p.id, `${p.full_name}${roles ? " (" + roles + ")" : ""}`, ""); }).join("")}</select></label>
      <label class="field">مبلغ (تومان) *<input type="number" name="amount" id="payAmount" step="0.01" min="0.01" required value="${preset.amount || ""}"></label>
      <label class="field">روش پرداخت *<select name="method" id="payMethod">${Object.entries(LABELS.method).map(([k, v]) => opt(k, v, "cash")).join("")}</select></label>
      <label class="field">دسته‌بندی (اختیاری)<select name="categoryId" id="payCategory">${opt("", "بدون دسته‌بندی", "")}</select></label>
      <label class="field">حساب مالی (اختیاری)<select name="accountId" id="payAccount">${opt("", "بدون حساب مشخص", "")}${activeAccounts.map((a) => opt(a.id, `${a.title} — ${LABELS.accountType[a.account_type] || a.account_type}`, "")).join("")}</select></label>
      <label class="field" id="payInvoiceField">فاکتور فروش مرتبط (اختیاری)<select name="invoiceId" id="payInvoice">${opt("", "بدون فاکتور مشخص", preset.invoiceId || "")}${invoices.map((i) => opt(i.id, `${i.number} — ${i.customer_name || ""} — مانده ${fmt(i.remaining)} تومان`, preset.invoiceId || "")).join("")}</select></label>
      <label class="field">پروژه مرتبط (اختیاری)<select name="projectId" id="payProject">${opt("", "بدون پروژه", preset.projectId || "")}${projects.map((p) => opt(p.id, `${p.title}${p.code ? ` (${p.code})` : ""}`, preset.projectId || "")).join("")}</select></label>
      <label class="field wide">توضیحات<input type="text" name="description" maxlength="500" placeholder="مثلاً: دریافت بابت فاکتور، پرداخت دستمزد..."></label>
      <div class="field wide hidden" id="chequeFields"><div class="form-grid three">
        <label class="field">شماره چک *<input type="text" name="chequeNumber" maxlength="60"></label>
        <label class="field">تاریخ سررسید (شمسی) *${jInput("chequeDueDate", "")}</label>
        <label class="field">وضعیت چک<select name="chequeStatus">${opt("pending", "در انتظار وصول", "pending")}${opt("cashed", "وصول‌شده")}${opt("returned", "برگشتی")}</select></label>
      </div></div>
      <label class="field wide">پیوست سند/فیش (اختیاری — حداکثر ۳ فایل تا ۲ مگابایت)<input type="file" name="attachmentFiles" accept="image/jpeg,image/png,image/webp,application/pdf" multiple></label>
    </div>
    <div class="alert warn" style="margin-top:10px">اسناد مالی پس از ثبت قابل ویرایش یا حذف نیستند؛ در صورت اشتباه می‌توانید سند را ابطال کنید (سند باقی می‌ماند) یا برای چک وضعیت «برگشتی» ثبت کنید.</div>`;

  openModal({
    title: direction === "in" ? "ثبت دریافت از مشتری" : "ثبت پرداخت به شخص", wide: true, html, submitText: "ثبت سند مالی",
    onMount(form) {
      const dirSel = form.querySelector("#payDirection"), custField = form.querySelector("#payCustomerField"), custSel = form.querySelector("#payCustomer");
      const personField = form.querySelector("#payPersonField"), personSel = form.querySelector("#payPerson"), invField = form.querySelector("#payInvoiceField"), invSel = form.querySelector("#payInvoice");
      const methodSel = form.querySelector("#payMethod"), chequeFields = form.querySelector("#chequeFields");
      const catSel = form.querySelector("#payCategory");
      const rebuildCategories = () => {
        const dir = dirSel.value;
        const current = catSel.value;
        catSel.innerHTML = opt("", "بدون دسته‌بندی", current) + activeCategories
          .filter((c) => c.direction === "both" || c.direction === dir)
          .map((c) => opt(c.id, c.title, current)).join("");
      };
      const sync = () => {
        const dir = dirSel.value;
        custField.classList.toggle("hidden", dir !== "in");
        invField.classList.toggle("hidden", dir !== "in");
        personField.classList.toggle("hidden", dir !== "out");
        chequeFields.classList.toggle("hidden", methodSel.value !== "cheque");
        rebuildCategories();
      };
      dirSel.addEventListener("change", sync); methodSel.addEventListener("change", sync);
      invSel.addEventListener("change", () => {
        const inv = invoices.find((i) => Number(i.id) === Number(invSel.value));
        if (inv) {
          form.querySelector("#payAmount").value = inv.remaining > 0 ? inv.remaining : inv.total;
          if (inv.project_id) form.querySelector("#payProject").value = String(inv.project_id);
        }
      });
      if (preset.invoiceId) {
        const inv = invoices.find((i) => Number(i.id) === Number(preset.invoiceId));
        if (inv && !form.querySelector("#payAmount").value) form.querySelector("#payAmount").value = inv.remaining > 0 ? inv.remaining : inv.total;
      }
      sync();
    },
    async onSubmit(fd, form) {
      const payload = {
        direction: fd.get("direction"), amount: Number(fd.get("amount")), method: fd.get("method"),
        paymentDate: fd.get("paymentDate"), description: fd.get("description"),
        customerId: fd.get("customerId") ? Number(fd.get("customerId")) : null,
        personId: fd.get("personId") ? Number(fd.get("personId")) : null,
        projectId: fd.get("projectId") ? Number(fd.get("projectId")) : null,
        invoiceId: fd.get("invoiceId") ? Number(fd.get("invoiceId")) : null,
        categoryId: fd.get("categoryId") ? Number(fd.get("categoryId")) : null,
        accountId: fd.get("accountId") ? Number(fd.get("accountId")) : null
      };
      if (fd.get("method") === "cheque") {
        payload.chequeNumber = fd.get("chequeNumber"); payload.chequeDueDate = fd.get("chequeDueDate"); payload.chequeStatus = fd.get("chequeStatus") || "pending";
      }
      const fileInput = form.querySelector("[name=attachmentFiles]");
      payload.attachments = await prepareAttachments(fileInput ? fileInput.files : []);
      await POST("/api/payments", payload);
      closeModal(); toast(fd.get("direction") === "in" ? "دریافت ثبت شد." : "پرداخت ثبت شد.");
      if (state.page !== "finance") navigate("finance"); else { state.financeTab = "payments"; renderPage(); }
    }
  });
}

/* --------------------------------- Persons --------------------------------- */
async function renderPersonsTab(body) {
  const actions = $("#financeActions");
  if (actions) actions.innerHTML = `<button class="btn primary" data-action="new-person">+ شخص جدید</button><button class="btn ghost" data-action="export-excel" data-type="persons">خروجی اکسل</button>`;
  const qs = new URLSearchParams();
  if (state.personsRoleFilter) qs.set("role", state.personsRoleFilter);
  const rows = await GET(`/api/persons?${qs.toString()}`);
  let html = `<form class="toolbar" id="personFilterForm">
      <select name="role">${opt("", "همه اشخاص", state.personsRoleFilter)}${opt("marketer", "بازاریاب", state.personsRoleFilter)}${opt("supplier", "تأمین‌کننده", state.personsRoleFilter)}${opt("contractor", "پیمانکار", state.personsRoleFilter)}</select>
      <button class="btn ghost" type="submit">فیلتر</button>
      <span class="muted">مانده حساب منفی و قرمز = ما به این شخص بدهکاریم (خریدهای ثبت‌شده منهای پرداخت‌های معتبر).</span>
    </form>
    <div class="table-panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>نام / شرکت</th><th>نوع</th><th>نقش‌ها</th><th>تلفن</th><th>مانده حساب (بدهی ما)</th><th>مشتریان (بازاریاب)</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody>`;
  if (!rows.length) html += emptyRow(8, "شخصی ثبت نشده است.");
  for (const p of rows) {
    const roles = [p.is_marketer ? pill("بازاریاب", "info") : "", p.is_supplier ? pill("تأمین‌کننده", "good") : "", p.is_contractor ? pill("پیمانکار", "warn") : ""].join("");
    const personBalance = Number(p.is_supplier) ? num(p.paid_total) - num(p.purchases_total) : 0;
    html += `<tr><td class="wrap"><b>${esc(p.full_name)}</b>${p.representative_name ? `<br><small class="muted">نماینده: ${esc(p.representative_name)}</small>` : ""}</td>
      <td>${pill(LABELS.personType[p.person_type] || "حقیقی")}</td><td>${roles}</td><td>${esc(p.phone || "—")}</td>
      <td>${Number(p.is_supplier) ? `${balanceHtml(personBalance)}${num(p.our_debt) !== 0 ? `<br><small class="muted">خرید ${money(p.purchases_total)} • پرداخت ${money(p.paid_total)}</small>` : ""}` : "—"}</td>
      <td>${p.is_marketer ? faDigits(p.customers_count) : "—"}</td>
      <td>${Number(p.is_active) ? pill("فعال", "good") : pill("غیرفعال", "bad")}</td>
      <td><button class="btn sm ghost" data-action="open-person" data-id="${p.id}">مشاهده / گزارش</button> <button class="btn sm ghost" data-action="edit-person" data-id="${p.id}">ویرایش</button></td></tr>`;
  }
  html += `</tbody></table></div></div>`;
  body.innerHTML = html;
  const pf = $("#personFilterForm");
  if (pf) pf.addEventListener("submit", (e) => { e.preventDefault(); state.personsRoleFilter = String(new FormData(pf).get("role") || ""); renderPage(); });
}

ACTIONS["new-person"] = () => openPersonForm(null);
ACTIONS["edit-person"] = async (el) => {
  const list = await GET("/api/persons").catch(() => []);
  const p = list.find((x) => Number(x.id) === Number(el.dataset.id));
  if (!p) return toast("شخص پیدا نشد.", "error");
  openPersonForm(p);
};

function openPersonForm(p) {
  const html = `<div class="form-grid">
    <label class="field">نوع شخص<select name="personType" id="personTypeSel">${opt("natural", "شخص حقیقی", p ? p.person_type : "natural")}${opt("legal", "شخص حقوقی (شرکت)", p ? p.person_type : "natural")}</select></label>
    <label class="field"><span id="personNameLabel">نام و نام خانوادگی *</span><input name="fullName" required maxlength="190" value="${esc(p ? p.full_name : "")}"></label>
    <label class="field" id="personRepField">نام نماینده شرکت<input name="representativeName" maxlength="190" value="${esc(p ? p.representative_name || "" : "")}"></label>
    <label class="field">تلفن<input name="phone" maxlength="30" value="${esc(p ? p.phone || "" : "")}"></label>
    <label class="field">آدرس<input name="address" maxlength="500" value="${esc(p ? p.address || "" : "")}"></label>
    <label class="field">موقعیت<input name="location" maxlength="255" value="${esc(p ? p.location || "" : "")}"></label>
    <div class="field wide">نقش‌ها (حداقل یکی) *<div class="chips-list">
      <label class="chip"><input type="checkbox" name="isMarketer" ${p && p.is_marketer ? "checked" : ""}> بازاریاب</label>
      <label class="chip"><input type="checkbox" name="isSupplier" ${p && p.is_supplier ? "checked" : ""}> تأمین‌کننده</label>
      <label class="chip"><input type="checkbox" name="isContractor" ${p && p.is_contractor ? "checked" : ""}> پیمانکار</label>
    </div></div>
    <label class="field wide">یادداشت<textarea name="notes" maxlength="2000">${esc(p ? p.notes || "" : "")}</textarea></label>
    <label class="field" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="isActive" ${!p || Number(p.is_active) ? "checked" : ""} style="width:auto"> فعال</label>
  </div>`;
  openModal({
    title: p ? `ویرایش شخص: ${p.full_name}` : "ثبت شخص جدید", wide: true, html, submitText: p ? "ذخیره تغییرات" : "ثبت شخص",
    onMount(form) {
      const typeSel = form.querySelector("#personTypeSel");
      const sync = () => {
        const legal = typeSel.value === "legal";
        form.querySelector("#personNameLabel").textContent = legal ? "نام شرکت *" : "نام و نام خانوادگی *";
        form.querySelector("#personRepField").classList.toggle("hidden", !legal);
      };
      typeSel.addEventListener("change", sync); sync();
    },
    async onSubmit(fd) {
      const payload = {
        personType: fd.get("personType"), fullName: fd.get("fullName"), representativeName: fd.get("representativeName"),
        phone: fd.get("phone"), address: fd.get("address"), location: fd.get("location"), notes: fd.get("notes"),
        isMarketer: fd.get("isMarketer") === "on", isSupplier: fd.get("isSupplier") === "on", isContractor: fd.get("isContractor") === "on",
        isActive: fd.get("isActive") === "on"
      };
      if (p) await PUT(`/api/persons/${p.id}`, payload); else await POST("/api/persons", payload);
      closeModal(); toast(p ? "اطلاعات شخص به‌روزرسانی شد." : "شخص جدید ثبت شد."); state.financeTab = "persons"; renderPage();
    }
  });
}

ACTIONS["open-person"] = (el) => openPersonDetail(Number(el.dataset.id));

async function openPersonDetail(id, from = "", to = "") {
  let data;
  try {
    const qs = new URLSearchParams(); if (from) qs.set("from", from); if (to) qs.set("to", to);
    data = await GET(`/api/persons/${id}?${qs.toString()}`);
  } catch (e) { toast(e.message, "error"); return; }
  const p = data.person, r = data.report;
  const roles = [p.is_marketer ? "بازاریاب" : "", p.is_supplier ? "تأمین‌کننده" : "", p.is_contractor ? "پیمانکار" : ""].filter(Boolean).join("، ");
  const html = `
    <div class="hero"><div><h3>${esc(p.full_name)} ${pill(LABELS.personType[p.person_type] || "حقیقی")}</h3><div class="muted">${roles} • ${esc(p.phone || "بدون تلفن")}${p.location ? ` • ${esc(p.location)}` : ""}</div></div></div>
    ${p.notes ? `<div class="alert info">${esc(p.notes)}</div>` : ""}
    <form class="toolbar" id="personReportForm">
      <label class="muted">از تاریخ</label>${jInput("from", r.from)}
      <label class="muted">تا تاریخ</label>${jInput("to", r.to)}
      <button class="btn primary sm" type="submit">محاسبه گزارش</button>
    </form>
    ${r.supplier ? `
    <div class="mini-stats">
      <div class="mini-stat"><small>جمع خرید از این شخص (فاکتورهای خرید)</small><b>${money(r.supplier.purchasesTotal)}</b></div>
      <div class="mini-stat"><small>جمع پرداختی معتبر به این شخص</small><b>${money(r.supplier.paidTotal)}</b></div>
      <div class="mini-stat"><small>مانده حساب (منفی و قرمز = بدهی ما به این شخص)</small>${balanceHtml(r.supplier.balance)}</div>
      <div class="mini-stat"><small>تعداد فاکتورهای خرید</small><b>${faDigits(r.supplier.invoices.length)}</b></div>
    </div>
    ${r.supplier.invoices.length ? `<div class="panel-head"><h4>فاکتورهای خرید از این شخص</h4></div>
    <div class="table-wrap" style="margin-bottom:16px"><table class="data-table"><thead><tr><th>شماره</th><th>تاریخ</th><th>تعداد اقلام</th><th>مبلغ کل</th><th>توضیحات</th></tr></thead><tbody>
      ${r.supplier.invoices.map((pi) => `<tr><td><b>${esc(pi.number || "—")}</b></td><td>${faDate(pi.invoice_date)}</td><td>${faDigits(pi.items_count)}</td><td>${money(pi.total)}</td><td class="wrap">${esc(pi.notes || "—")}</td></tr>`).join("")}
    </tbody></table></div>` : ""}
    ${r.supplier.payments.length ? `<div class="panel-head"><h4>پرداخت‌های به این شخص</h4></div>
    <div class="table-wrap" style="margin-bottom:16px"><table class="data-table"><thead><tr><th>تاریخ</th><th>روش</th><th>مبلغ</th><th>وضعیت چک</th><th>توضیحات</th></tr></thead><tbody>
      ${r.supplier.payments.map((pay) => `<tr><td>${faDate(pay.payment_date)}</td><td>${esc(LABELS.method[pay.method] || pay.method)}</td><td><b>−${money(pay.amount)}</b></td><td>${pay.method === "cheque" ? pill(LABELS.chequeStatus[pay.cheque_status] || "—", LABELS.chequeClass[pay.cheque_status]) : "—"}</td><td class="wrap">${esc(pay.description || "—")}</td></tr>`).join("")}
    </tbody></table></div>` : ""}` : ""}
    ${p.is_marketer ? `
    <div class="mini-stats">
      <div class="mini-stat"><small>دریافتی از مشتریان این بازاریاب در بازه</small><b>${money(r.totalReceived)}</b></div>
      <div class="mini-stat"><small>کل دریافتی از ابتدا</small><b>${money(r.allTimeReceived)}</b></div>
      <div class="mini-stat"><small>تعداد مشتریان معرفی‌شده</small><b>${faDigits(r.customers.length)}</b></div>
      <div class="mini-stat"><small>بازه گزارش</small><b class="sm" style="font-size:12px">${faDate(r.from)} تا ${faDate(r.to)}</b></div>
    </div>
    <div class="panel-head"><h4>مشتریان این بازاریاب</h4><span>دریافتی‌های معتبر (بدون چک برگشتی و اسناد ابطال‌شده) — مانده منفی قرمز یعنی ما به مشتری بدهکاریم</span></div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>مشتری</th><th>تلفن</th><th>دریافتی در بازه</th><th>کل دریافتی مشتری</th><th>کل فروش مشتری</th><th>مانده حساب</th></tr></thead><tbody>
      ${r.customers.length ? r.customers.map((c) => `<tr><td class="wrap"><b>${esc(c.full_name)}</b></td><td>${esc(c.phone || "—")}</td><td class="balance-positive">${money(c.received_in_range)}</td><td>${money(c.received_total)}</td><td>${money(c.invoiced_total)}</td><td>${balanceHtml(c.balance)}</td></tr>`).join("") : emptyRow(6, "مشتری‌ای به این بازاریاب متصل نیست.")}
    </tbody></table></div>` : ""}
    ${!p.is_marketer && !r.supplier ? `<div class="alert warn">این شخص نقش بازاریاب یا تأمین‌کننده ندارد؛ گزارشی برای نمایش وجود ندارد.</div>` : ""}`;
  openModal({
    title: "پرونده شخص", wide: true, html,
    onMount(form) {
      const f = form.querySelector("#personReportForm");
      if (f) f.addEventListener("submit", (e) => {
        e.preventDefault();
        try {
          const fd = formDataWithDates(f);
          openPersonDetail(id, String(fd.get("from") || ""), String(fd.get("to") || ""));
        } catch (err) { toast(err.message, "error"); }
      });
    }
  });
}
