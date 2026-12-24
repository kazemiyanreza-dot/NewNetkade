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
    <div class="tabs">${tabs.map(([k, l]) => `<button class="tab ${state.financeTab === k ? "active" : ""}" data-action="finance-tab" data-tab="${k}">${esc(l)}</button>`).join("")}</div>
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
  if (actions && can("finance.manage")) actions.innerHTML = `<button class="btn primary" data-action="new-invoice" data-type="${docType}">+ ${isSales ? "فاکتور فروش جدید" : "پیش‌فاکتور جدید"}</button>`;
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
      <label class="field">تاریخ فاکتور *<input type="date" name="invoiceDate" required value="${esc(invoice ? invoice.invoice_date : todayStr())}"></label>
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
  if (actions && can("finance.manage")) actions.innerHTML = `<button class="btn primary" data-action="new-payment" data-dir="in">+ ثبت دریافت</button><button class="btn ghost" data-action="new-payment" data-dir="out">+ ثبت پرداخت</button>`;
  const qs = new URLSearchParams();
  if (state.paymentDirFilter) qs.set("direction", state.paymentDirFilter);
  const rows = await GET(`/api/payments?${qs.toString()}`);
  const canManage = can("finance.manage");
  let html = `<form class="toolbar" id="payFilterForm">
      <select name="direction">${opt("", "همه اسناد (دریافت و پرداخت)", state.paymentDirFilter)}${opt("in", "فقط دریافت‌ها", state.paymentDirFilter)}${opt("out", "فقط پرداخت‌ها", state.paymentDirFilter)}</select>
      <button class="btn ghost" type="submit">فیلتر</button>
      <span class="muted">چک برگشتی و اسناد ابطال‌شده در مانده حساب و سود پروژه لحاظ نمی‌شوند.</span>
    </form>
    <div class="table-panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>تاریخ</th><th>نوع</th><th>طرف حساب</th><th>پروژه</th><th>فاکتور</th><th>روش</th><th>مبلغ</th><th>وضعیت چک</th><th>توضیحات</th><th>ثبت‌کننده</th>${canManage ? "<th>عملیات</th>" : ""}</tr></thead><tbody>`;
  if (!rows.length) html += emptyRow(canManage ? 11 : 10, "سند مالی ثبت نشده است.");
  for (const p of rows) {
    const voided = Boolean(p.voided_at);
    html += `<tr>
      <td>${faDate(p.payment_date)}</td>
      <td>${p.direction === "in" ? pill("دریافت", "good") : pill("پرداخت", "bad")}</td>
      <td class="wrap">${esc(p.direction === "in" ? p.customer_name || "—" : p.person_name || "—")}</td>
      <td>${esc(p.project_title || "—")}</td><td>${esc(p.invoice_number || "—")}</td>
      <td>${esc(LABELS.method[p.method] || p.method)}${p.method === "cheque" ? `<br><small class="muted">چک ${esc(p.cheque_number || "")} • سررسید ${faDate(p.cheque_due_date)}</small>` : ""}</td>
      <td><b>${money(p.amount)}</b>${voided ? ` ${pill("ابطال‌شده", "bad")}` : ""}</td>
      <td>${p.method === "cheque" ? (canManage && !voided ? `<select data-change="cheque-status" data-id="${p.id}">${opt("pending", "در انتظار وصول", p.cheque_status)}${opt("cashed", "وصول‌شده", p.cheque_status)}${opt("returned", "برگشتی", p.cheque_status)}</select>` : pill(LABELS.chequeStatus[p.cheque_status] || "—", LABELS.chequeClass[p.cheque_status])) : "—"}</td>
      <td class="wrap">${esc(p.description || "—")}${voided ? `<br><small class="muted">ابطال توسط ${esc(p.voided_by_name || "—")}</small>` : ""}</td>
      <td>${esc(p.created_by_name || "—")}</td>
      ${canManage ? `<td>${!voided ? `<button class="btn sm danger" data-action="void-payment" data-id="${p.id}">ابطال سند</button>` : "—"}</td>` : ""}</tr>`;
  }
  html += `</tbody></table></div></div>`;
  body.innerHTML = html;
  const pf = $("#payFilterForm");
  if (pf) pf.addEventListener("submit", (e) => { e.preventDefault(); state.paymentDirFilter = String(new FormData(pf).get("direction") || ""); renderPage(); });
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

async function openPaymentForm(direction, preset = {}) {
  let customers = [], persons = [], projects = [], invoices = [];
  try {
    [customers, persons, projects, invoices] = await Promise.all([
      lookup("customers", true).catch(() => []),
      GET("/api/lookups/persons").catch(() => []),
      lookup("projects", true).catch(() => []),
      GET("/api/lookups/invoices").catch(() => [])
    ]);
  } catch (_) { /* ignore */ }
  const html = `<div class="form-grid">
      <label class="field">نوع سند<select name="direction" id="payDirection">${opt("in", "دریافت از مشتری", direction)}${opt("out", "پرداخت به شخص (پیمانکار/تأمین‌کننده)", direction)}</select></label>
      <label class="field">تاریخ سند *<input type="date" name="paymentDate" required value="${todayStr()}"></label>
      <label class="field" id="payCustomerField">مشتری *<select name="customerId" id="payCustomer">${optionsFrom(customers, "id", "full_name", preset.customerId || "", "انتخاب مشتری")}</select></label>
      <label class="field hidden" id="payPersonField">شخص (پیمانکار/تأمین‌کننده) *<select name="personId" id="payPerson">${opt("", "انتخاب شخص", "")}${persons.map((p) => { const roles = [p.is_contractor ? "پیمانکار" : "", p.is_supplier ? "تأمین‌کننده" : "", p.is_marketer ? "بازاریاب" : ""].filter(Boolean).join("، "); return opt(p.id, `${p.full_name}${roles ? " (" + roles + ")" : ""}`, ""); }).join("")}</select></label>
      <label class="field">مبلغ (تومان) *<input type="number" name="amount" id="payAmount" step="0.01" min="0.01" required value="${preset.amount || ""}"></label>
      <label class="field">روش پرداخت *<select name="method" id="payMethod">${Object.entries(LABELS.method).map(([k, v]) => opt(k, v, "cash")).join("")}</select></label>
      <label class="field" id="payInvoiceField">فاکتور فروش مرتبط (اختیاری)<select name="invoiceId" id="payInvoice">${opt("", "بدون فاکتور مشخص", preset.invoiceId || "")}${invoices.map((i) => opt(i.id, `${i.number} — ${i.customer_name || ""} — مانده ${fmt(i.remaining)} تومان`, preset.invoiceId || "")).join("")}</select></label>
      <label class="field">پروژه مرتبط (اختیاری)<select name="projectId" id="payProject">${opt("", "بدون پروژه", preset.projectId || "")}${projects.map((p) => opt(p.id, `${p.title}${p.code ? ` (${p.code})` : ""}`, preset.projectId || "")).join("")}</select></label>
      <label class="field wide">توضیحات<input type="text" name="description" maxlength="500" placeholder="مثلاً: دریافت بابت فاکتور، پرداخت دستمزد..."></label>
      <div class="field wide hidden" id="chequeFields"><div class="form-grid three">
        <label class="field">شماره چک *<input type="text" name="chequeNumber" maxlength="60"></label>
        <label class="field">تاریخ سررسید *<input type="date" name="chequeDueDate"></label>
        <label class="field">وضعیت چک<select name="chequeStatus">${opt("pending", "در انتظار وصول", "pending")}${opt("cashed", "وصول‌شده")}${opt("returned", "برگشتی")}</select></label>
      </div></div>
    </div>
    <div class="alert warn" style="margin-top:10px">اسناد مالی پس از ثبت قابل ویرایش یا حذف نیستند؛ در صورت اشتباه می‌توانید سند را ابطال کنید (سند باقی می‌ماند) یا برای چک وضعیت «برگشتی» ثبت کنید.</div>`;

  openModal({
    title: direction === "in" ? "ثبت دریافت از مشتری" : "ثبت پرداخت به شخص", wide: true, html, submitText: "ثبت سند مالی",
    onMount(form) {
      const dirSel = form.querySelector("#payDirection"), custField = form.querySelector("#payCustomerField"), custSel = form.querySelector("#payCustomer");
      const personField = form.querySelector("#payPersonField"), personSel = form.querySelector("#payPerson"), invField = form.querySelector("#payInvoiceField"), invSel = form.querySelector("#payInvoice");
      const methodSel = form.querySelector("#payMethod"), chequeFields = form.querySelector("#chequeFields");
      const sync = () => {
        const dir = dirSel.value;
        custField.classList.toggle("hidden", dir !== "in");
        invField.classList.toggle("hidden", dir !== "in");
        personField.classList.toggle("hidden", dir !== "out");
        chequeFields.classList.toggle("hidden", methodSel.value !== "cheque");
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
    async onSubmit(fd) {
      const payload = {
        direction: fd.get("direction"), amount: Number(fd.get("amount")), method: fd.get("method"),
        paymentDate: fd.get("paymentDate"), description: fd.get("description"),
        customerId: fd.get("customerId") ? Number(fd.get("customerId")) : null,
        personId: fd.get("personId") ? Number(fd.get("personId")) : null,
        projectId: fd.get("projectId") ? Number(fd.get("projectId")) : null,
        invoiceId: fd.get("invoiceId") ? Number(fd.get("invoiceId")) : null
      };
      if (fd.get("method") === "cheque") {
        payload.chequeNumber = fd.get("chequeNumber"); payload.chequeDueDate = fd.get("chequeDueDate"); payload.chequeStatus = fd.get("chequeStatus") || "pending";
      }
      await POST("/api/payments", payload);
      closeModal(); toast(fd.get("direction") === "in" ? "دریافت ثبت شد." : "پرداخت ثبت شد.");
      if (state.page !== "finance") navigate("finance"); else { state.financeTab = "payments"; renderPage(); }
    }
  });
}

/* --------------------------------- Persons --------------------------------- */
async function renderPersonsTab(body) {
  const actions = $("#financeActions");
  if (actions) actions.innerHTML = `<button class="btn primary" data-action="new-person">+ شخص جدید</button>`;
  const qs = new URLSearchParams();
  if (state.personsRoleFilter) qs.set("role", state.personsRoleFilter);
  const rows = await GET(`/api/persons?${qs.toString()}`);
  let html = `<form class="toolbar" id="personFilterForm">
      <select name="role">${opt("", "همه اشخاص", state.personsRoleFilter)}${opt("marketer", "بازاریاب", state.personsRoleFilter)}${opt("supplier", "تأمین‌کننده", state.personsRoleFilter)}${opt("contractor", "پیمانکار", state.personsRoleFilter)}</select>
      <button class="btn ghost" type="submit">فیلتر</button>
    </form>
    <div class="table-panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>نام / شرکت</th><th>نوع</th><th>نقش‌ها</th><th>تلفن</th><th>مشتریان (بازاریاب)</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody>`;
  if (!rows.length) html += emptyRow(7, "شخصی ثبت نشده است.");
  for (const p of rows) {
    const roles = [p.is_marketer ? pill("بازاریاب", "info") : "", p.is_supplier ? pill("تأمین‌کننده", "good") : "", p.is_contractor ? pill("پیمانکار", "warn") : ""].join("");
    html += `<tr><td class="wrap"><b>${esc(p.full_name)}</b>${p.representative_name ? `<br><small class="muted">نماینده: ${esc(p.representative_name)}</small>` : ""}</td>
      <td>${pill(LABELS.personType[p.person_type] || "حقیقی")}</td><td>${roles}</td><td>${esc(p.phone || "—")}</td><td>${p.is_marketer ? faDigits(p.customers_count) : "—"}</td>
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
      <label class="muted">از تاریخ</label><input type="date" name="from" value="${esc(r.from)}">
      <label class="muted">تا تاریخ</label><input type="date" name="to" value="${esc(r.to)}">
      <button class="btn primary sm" type="submit">محاسبه گزارش</button>
    </form>
    ${p.is_marketer ? `
    <div class="mini-stats">
      <div class="mini-stat"><small>دریافتی از مشتریان این بازاریاب در بازه</small><b>${money(r.totalReceived)}</b></div>
      <div class="mini-stat"><small>کل دریافتی از ابتدا</small><b>${money(r.allTimeReceived)}</b></div>
      <div class="mini-stat"><small>تعداد مشتریان معرفی‌شده</small><b>${faDigits(r.customers.length)}</b></div>
      <div class="mini-stat"><small>بازه گزارش</small><b class="sm" style="font-size:12px">${faDate(r.from)} تا ${faDate(r.to)}</b></div>
    </div>
    <div class="panel-head"><h4>مشتریان این بازاریاب</h4><span>دریافتی‌های معتبر (بدون چک برگشتی و اسناد ابطال‌شده)</span></div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>مشتری</th><th>تلفن</th><th>دریافتی در بازه</th><th>کل دریافتی مشتری</th><th>کل فروش مشتری</th><th>مانده حساب</th></tr></thead><tbody>
      ${r.customers.length ? r.customers.map((c) => `<tr><td class="wrap"><b>${esc(c.full_name)}</b></td><td>${esc(c.phone || "—")}</td><td class="balance-positive">${money(c.received_in_range)}</td><td>${money(c.received_total)}</td><td>${money(c.invoiced_total)}</td><td>${money(c.balance)}</td></tr>`).join("") : emptyRow(6, "مشتری‌ای به این بازاریاب متصل نیست.")}
    </tbody></table></div>` : `<div class="alert warn">این شخص نقش بازاریاب ندارد؛ گزارش عملکرد بازاریابی فقط برای بازاریابان نمایش داده می‌شود.</div>`}`;
  openModal({
    title: "پرونده شخص", wide: true, html,
    onMount(form) {
      const f = form.querySelector("#personReportForm");
      if (f) f.addEventListener("submit", (e) => {
        e.preventDefault();
        const fd = new FormData(f);
        openPersonDetail(id, String(fd.get("from") || ""), String(fd.get("to") || ""));
      });
    }
  });
}
