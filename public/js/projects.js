/* Projects: list, form, detail (tabs: overview/customers/team/tasks/finance/history/chat) */
"use strict";

function canManageThisProject(p) { return can("projects.manage") || (p && Number(p.manager_id) === Number(state.user.id)); }

PAGES.projects = async () => {
  if (state.projectView) return renderProjectDetail(state.projectView);
  const f = state.projectFilters;
  const qs = new URLSearchParams({ archived: f.archived === "archived" ? "1" : "active" });
  if (f.q) qs.set("q", f.q);
  if (f.tag) qs.set("tag", f.tag);
  const [projects, tags] = await Promise.all([GET(`/api/projects?${qs.toString()}`), GET("/api/tags?scope=project").catch(() => [])]);
  const canBulk = can("projects.manage") || can("users.manage");
  let html = `<div class="page-heading"><div><h3>پروژه‌ها</h3><p>مدیریت پروژه‌ها، مشتریان، تیم، وظایف، اسناد مالی، پیوست‌ها و تاریخچه</p></div>
    <div class="head-actions">
      ${can("tags.manage") ? `<button class="btn ghost" data-action="manage-tags" data-scope="project">برچسب‌ها</button>` : ""}
      ${canBulk ? `<button class="btn ghost" data-action="bulk-access" data-scope="project">دسترسی گروهی با برچسب</button>` : ""}
      ${can("projects.manage") ? `<button class="btn primary" data-action="new-project">+ پروژه جدید</button>` : ""}
    </div></div>
    <div class="tabs">
      <button class="tab ${f.archived === "active" ? "active" : ""}" data-action="project-arch-tab" data-archived="active">پروژه‌های فعال</button>
      <button class="tab ${f.archived === "archived" ? "active" : ""}" data-action="project-arch-tab" data-archived="archived">بایگانی پروژه‌ها</button>
    </div>
    <form class="toolbar" id="projectFilterForm">
      <input class="search" type="text" name="q" placeholder="جستجو: عنوان، کد، موقعیت..." value="${esc(f.q)}">
      <select name="tag">${opt("", "همه برچسب‌ها", f.tag)}${tags.map((t) => opt(t.id, t.title, f.tag)).join("")}</select>
      <button class="btn ghost" type="submit">جستجو</button>
    </form>
    <div class="table-panel"><div class="table-wrap"><table class="data-table">
    <thead><tr><th>کد</th><th>عنوان پروژه</th><th>مسئول</th><th>وضعیت</th><th>مشتریان</th><th>تیم</th><th>وظایف باز</th><th>فروش</th><th>سود</th><th>عملیات</th></tr></thead><tbody>`;
  if (!projects.length) html += emptyRow(10, f.archived === "archived" ? "پروژه‌ای در بایگانی نیست." : "پروژه‌ای یافت نشد.");
  for (const p of projects) {
    html += `<tr>
      <td>${esc(p.code || "—")}</td>
      <td class="wrap"><a href="#" data-action="open-project" data-id="${p.id}"><b>${esc(p.title)}</b></a><br>${tagsHtml(p.tags)}</td>
      <td>${esc(p.manager_name || "—")}</td>
      <td>${projectStatusPill(p)}</td>
      <td>${faDigits(p.customer_count)}</td><td>${faDigits(p.team_count)}</td>
      <td>${p.open_tasks ? pill(faDigits(p.open_tasks), "info") : faDigits(0)}</td>
      <td>${money(p.invoice_total)}</td>
      <td class="${p.profit >= 0 ? "balance-positive" : "balance-negative"}">${money(p.profit)}</td>
      <td><button class="btn sm ghost" data-action="open-project" data-id="${p.id}">مشاهده</button> ${canManageThisProject(p) ? `<button class="btn sm ghost" data-action="edit-project" data-id="${p.id}">ویرایش</button>` : ""}</td></tr>`;
  }
  html += `</tbody></table></div></div>`;
  setTimeout(() => {
    const form = $("#projectFilterForm");
    if (form) form.addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      state.projectFilters.q = String(fd.get("q") || "").trim();
      state.projectFilters.tag = String(fd.get("tag") || "");
      renderPage();
    });
  }, 0);
  return html;
};

ACTIONS["project-arch-tab"] = (el) => { state.projectFilters.archived = el.dataset.archived; renderPage(); };
ACTIONS["new-project"] = () => openProjectForm(null);
ACTIONS["edit-project"] = async (el) => {
  try { const d = await GET(`/api/projects/${el.dataset.id}`); closeModal(); openProjectForm(d); }
  catch (e) { toast(e.message, "error"); }
};

async function openProjectForm(detail) {
  const p = detail ? detail.project : null;
  const [tags, users, customers] = await Promise.all([
    GET("/api/tags?scope=project").catch(() => []),
    GET("/api/lookups/users").catch(() => []),
    GET("/api/lookups/customers").catch(() => [])
  ]);
  const tagIds = detail ? detail.tags.map((t) => t.id) : [];
  const customerIds = detail ? detail.customers.map((c) => c.id) : [];
  const userIds = detail ? detail.team.map((u) => u.id) : [];
  const managerId = p ? p.manager_id || state.user.id : state.user.id;
  const html = `<div class="form-grid">
    <label class="field wide">عنوان پروژه *<input name="title" required maxlength="190" value="${esc(p ? p.title : "")}"></label>
    <label class="field">موقعیت / آدرس<input name="location" maxlength="500" value="${esc(p ? p.location || "" : "")}"></label>
    <label class="field">مسئول پروژه<select name="managerId">${optionsFrom(users, "id", "full_name", managerId)}</select></label>
    <label class="field">تاریخ شروع<input type="date" name="startDate" value="${esc(p ? p.start_date || "" : todayStr())}"></label>
    <label class="field">تاریخ پایان (اختیاری)<input type="date" name="endDate" value="${esc(p ? p.end_date || "" : "")}"></label>
    <label class="field wide">توضیحات<textarea name="notes" maxlength="4000">${esc(p ? p.notes || "" : "")}</textarea></label>
    <div class="field wide">برچسب‌ها${checkListHtml("tagIds", tags, tagIds)}</div>
    <div class="field">مشتریان پروژه${checkListHtml("customerIds", customers, customerIds, "full_name")}</div>
    <div class="field">اعضای تیم پروژه (دسترسی به پروژه)${checkListHtml("userIds", users, userIds, "full_name")}</div>
  </div>`;
  openModal({
    title: p ? `ویرایش پروژه: ${p.title}` : "ایجاد پروژه جدید", wide: true, html, submitText: p ? "ذخیره تغییرات" : "ایجاد پروژه",
    async onSubmit(fd, form) {
      const payload = {
        title: fd.get("title"), location: fd.get("location"), notes: fd.get("notes"),
        managerId: fd.get("managerId") ? Number(fd.get("managerId")) : null,
        startDate: fd.get("startDate") || null, endDate: fd.get("endDate") || null,
        tagIds: checkedValues(form, "tagIds"), customerIds: checkedValues(form, "customerIds"), userIds: checkedValues(form, "userIds")
      };
      if (p) { await PUT(`/api/projects/${p.id}`, payload); closeModal(); toast("پروژه به‌روزرسانی شد."); if (state.projectView === Number(p.id)) { renderPage(); } else renderPage(); }
      else {
        const res = await POST("/api/projects", payload);
        closeModal(); toast("پروژه جدید ایجاد شد.");
        state.projectView = res.id; state.projTab = "overview"; navigate("projects", { projectId: res.id });
      }
    }
  });
}

ACTIONS["open-project"] = (el) => { state.projectView = Number(el.dataset.id); state.projTab = "overview"; navigate("projects", { projectId: Number(el.dataset.id) }); };
ACTIONS["proj-back"] = () => { state.projectView = null; state.projectDetail = null; renderPage(); };
ACTIONS["proj-tab"] = (el) => { state.projTab = el.dataset.tab; renderPage(); };
ACTIONS["toggle-project-status"] = async (el) => {
  const id = Number(el.dataset.id);
  const status = el.dataset.status;
  if (status === "completed" && !confirm("پروژه تکمیل و بایگانی شود؟")) return;
  if (status === "in_progress" && !confirm("پروژه از بایگانی خارج و مجدداً فعال شود؟")) return;
  try { await POST(`/api/projects/${id}/status`, { status }); toast(status === "completed" ? "پروژه تکمیل و بایگانی شد." : "پروژه مجدداً فعال شد."); renderPage(); }
  catch (e) { toast(e.message, "error"); }
};

function historyText(h) {
  const d = h.details || {};
  switch (h.event_type) {
    case "created": return `ایجاد پروژه با مسئولیت ${d.manager_id ? "کاربر #" + faDigits(d.manager_id) : "—"}`;
    case "status_changed": return `${LABELS.projectStatus[d.from] || d.from || "—"} ← ${LABELS.projectStatus[d.to] || d.to || "—"}`;
    case "customer_added": return d.name ? `افزودن مشتری: ${d.name}` : `افزودن مشتری #${faDigits(d.customer_id || "")}`;
    case "customer_removed": return `حذف مشتری #${faDigits(d.customer_id || "")}`;
    case "user_added": return d.name ? `افزودن عضو تیم: ${d.name}` : `افزودن عضو تیم #${faDigits(d.user_id || "")}`;
    case "user_removed": return `حذف عضو تیم #${faDigits(d.user_id || "")}`;
    case "invoice_issued": return `فاکتور ${d.number || ""} به مبلغ ${money(d.total)}`;
    case "invoice_cancelled": return `ابطال فاکتور ${d.number || ""} به مبلغ ${money(d.total)}`;
    case "proforma_converted": return `تبدیل پیش‌فاکتور به فاکتور ${d.number || ""} به مبلغ ${money(d.total)}`;
    case "payment_recorded": return `${d.direction === "in" ? "دریافت" : "پرداخت"} ${money(d.amount)} (${LABELS.method[d.method] || d.method || ""})`;
    case "payment_voided": return "ابطال سند مالی";
    case "cheque_status_changed": return `وضعیت چک: ${LABELS.chequeStatus[d.cheque_status] || d.cheque_status || ""}`;
    case "task_created": return `وظیفه «${d.title || ""}» ارجاع شد${d.assignee_name ? " به " + d.assignee_name : ""}`;
    case "task_status_changed": return `وظیفه «${d.title || ""}»: ${LABELS.taskStatus[d.from] || d.from || "—"} ← ${LABELS.taskStatus[d.to] || d.to || "—"}`;
    case "message": return `پیام: ${d.excerpt || ""}`;
    case "attachment_added": return `پیوست: ${d.file_name || ""}`;
    case "attachment_removed": return `حذف پیوست: ${d.file_name || ""}`;
    case "stock_in": return `ورود ${faDigits(d.quantity)} عدد ${d.name || "کالا"} به انبار`;
    case "stock_adjusted": return `اصلاح موجودی ${d.name || "کالا"} به میزان ${faDigits(d.quantity)}`;
    default: return d.title || (Object.keys(d).length ? JSON.stringify(d) : "");
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => { const s = String(reader.result || ""); resolve(s.includes(",") ? s.slice(s.indexOf(",") + 1) : s); };
    reader.onerror = () => reject(new Error("خواندن فایل ناموفق بود."));
    reader.readAsDataURL(file);
  });
}

async function renderProjectDetail(id) {
  let d;
  try { d = await GET(`/api/projects/${id}`); }
  catch (e) { state.projectView = null; return `<div class="alert bad">${esc(e.message)}</div><button class="btn ghost" data-action="proj-back">بازگشت به پروژه‌ها</button>`; }
  state.projectDetail = d;
  const p = d.project;
  const s = d.summary;
  const canManage = p.canManage;
  const tab = state.projTab || "overview";

  let html = `<div class="hero"><div><button class="btn sm ghost" data-action="proj-back" style="margin-bottom:8px">→ بازگشت به لیست پروژه‌ها</button>
      <h3>${esc(p.title)} ${pill(p.code || "")} ${projectStatusPill(p)}</h3>
      <div class="muted">${esc(p.location || "بدون موقعیت")} • مسئول: ${esc(p.manager_name || "—")} • شروع: ${faDate(p.start_date)}${p.end_date ? ` • پایان: ${faDate(p.end_date)}` : ""}</div></div>
    <div class="head-actions">
      ${canManage ? `<button class="btn ghost" data-action="edit-project" data-id="${p.id}">ویرایش پروژه</button>` : ""}
      ${canManage && !p.archived_at ? `<button class="btn warn" data-action="toggle-project-status" data-id="${p.id}" data-status="completed">تکمیل و بایگانی</button>` : ""}
      ${canManage && p.archived_at ? `<button class="btn primary" data-action="toggle-project-status" data-id="${p.id}" data-status="in_progress">خروج از بایگانی و فعال‌سازی</button>` : ""}
    </div></div>
    ${p.archived_at ? `<div class="alert warn">این پروژه در تاریخ ${faDateTime(p.archived_at)} بایگانی شده است.</div>` : ""}
    <div class="mini-stats">
      <div class="mini-stat"><small>فروش پروژه (فاکتور صادرشده)</small><b>${money(s.invoice_total)}</b></div>
      <div class="mini-stat"><small>دریافتی پروژه</small><b class="balance-positive">${money(s.received_total)}</b></div>
      <div class="mini-stat"><small>پرداختی پروژه (خارج)</small><b>${money(s.out_payments)}</b></div>
      <div class="mini-stat"><small>سود پروژه (پس از بهای کالا)</small><b class="${s.profit >= 0 ? "balance-positive" : "balance-negative"}">${money(s.profit)}</b><small>بهای کالای فروش‌رفته: ${money(s.cogs)}</small></div>
    </div>
    <div class="tabs">
      ${[["overview", "اطلاعات کلی"], ["customers", `مشتریان (${faDigits(d.customers.length)})`], ["team", `تیم (${faDigits(d.team.length)})`], ["tasks", `وظایف (${faDigits(d.tasks.length)})`], ["finance", "اسناد مالی"], ["history", "تاریخچه"], ["chat", `گفتگو و پیوست‌ها (${faDigits(d.messages.length)})`]]
        .map(([k, l]) => `<button class="tab ${tab === k ? "active" : ""}" data-action="proj-tab" data-tab="${k}">${esc(l)}</button>`).join("")}
    </div>`;

  if (tab === "overview") {
    html += `<div class="panel"><div class="panel-head"><h4>اطلاعات پروژه</h4></div>
      <div class="kv">
        <div><b>کد پروژه</b>${esc(p.code || "—")}</div>
        <div><b>مسئول پروژه</b>${esc(p.manager_name || "—")}</div>
        <div><b>ایجادکننده</b>${esc(p.creator_name || "—")}</div>
        <div><b>تاریخ ایجاد</b>${faDateTime(p.created_at)}</div>
        <div><b>تاریخ شروع</b>${faDate(p.start_date)}</div>
        <div><b>تاریخ پایان</b>${p.end_date ? faDate(p.end_date) : "—"}</div>
        <div><b>موقعیت</b>${esc(p.location || "—")}</div>
        <div><b>برچسب‌ها</b>${tagsHtml(d.tags)}</div>
        <div style="grid-column:1/-1"><b>توضیحات</b>${esc(p.notes || "—").replace(/\n/g, "<br>")}</div>
        <div style="grid-column:1/-1"><b>کاربران دارای دسترسی صریح</b>${d.accessUsers.length ? d.accessUsers.map((u) => esc(u.full_name)).join("، ") : "—"}</div>
      </div></div>`;
  }

  if (tab === "customers") {
    let allCustomers = [];
    if (canManage) allCustomers = await lookup("customers", true).catch(() => []);
    const existing = d.customers.map((c) => Number(c.id));
    const toAdd = allCustomers.filter((c) => !existing.includes(Number(c.id)));
    html += `<div class="panel"><div class="panel-head"><h4>مشتریان پروژه و مانده حساب</h4>${canManage ? `<span>افزودن مشتری از لیست زیر</span>` : ""}</div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>مشتری</th><th>تلفن</th><th>فروش این پروژه</th><th>دریافتی این پروژه</th><th>مانده این پروژه</th><th>مانده کل مشتری</th>${canManage ? "<th>عملیات</th>" : ""}</tr></thead><tbody>` +
      (d.customers.length ? d.customers.map((c) => `<tr><td class="wrap"><b>${esc(c.full_name)}</b></td><td>${esc(c.phone || "—")}</td><td>${money(c.project_invoiced)}</td><td>${money(c.project_received)}</td><td>${money(c.project_balance)}</td><td>${money(c.total_balance)}</td>
        ${canManage ? `<td><button class="btn sm danger" data-proj-remove-customer="${c.id}">حذف از پروژه</button></td>` : ""}</tr>`).join("") : emptyRow(canManage ? 7 : 6, "مشتری‌ای به این پروژه متصل نیست.")) +
      `</tbody></table></div>
      ${canManage ? `<div class="toolbar" style="margin-top:12px">${toAdd.length ? `<select id="addCustomerSel">${optionsFrom(toAdd, "id", "full_name", "", "انتخاب مشتری برای افزودن...")}</select><button type="button" class="btn primary sm" id="addCustomerBtn">افزودن مشتری</button>` : `<span class="muted">همه مشتریان قابل دسترس به این پروژه متصل هستند.</span>`}</div>` : ""}</div>`;
  }

  if (tab === "team") {
    let users = [];
    if (canManage) users = await lookup("users", true).catch(() => []);
    const teamIds = d.team.map((u) => Number(u.id));
    const toAdd = users.filter((u) => !teamIds.includes(Number(u.id)));
    html += `<div class="panel"><div class="panel-head"><h4>اعضای تیم پروژه</h4><span>اعضای تیم به این پروژه و وظایف آن دسترسی دارند</span></div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>نام کاربر</th><th>نام کاربری</th><th>نقش</th><th>تاریخ افزودن</th>${canManage ? "<th>عملیات</th>" : ""}</tr></thead><tbody>` +
      (d.team.length ? d.team.map((u) => `<tr><td><b>${esc(u.full_name)}</b>${Number(u.id) === Number(p.manager_id) ? ` ${pill("مسئول پروژه", "good")}` : ""}</td><td>${esc(u.username)}</td><td>${esc(LABELS.role[u.role] || u.role)}</td><td>${faDateTime(u.added_at)}</td>
        ${canManage ? `<td>${Number(u.id) !== Number(p.manager_id) ? `<button class="btn sm danger" data-proj-remove-user="${u.id}">حذف از تیم</button>` : "—"}</td>` : ""}</tr>`).join("") : emptyRow(canManage ? 5 : 4, "عضوی به تیم اضافه نشده است.")) +
      `</tbody></table></div>
      ${canManage ? `<div class="toolbar" style="margin-top:12px">${toAdd.length ? `<select id="addUserSel">${optionsFrom(toAdd, "id", "full_name", "", "انتخاب کاربر برای افزودن به تیم...")}</select><button type="button" class="btn primary sm" id="addUserBtn">افزودن به تیم</button>` : `<span class="muted">همه کاربران فعال در تیم هستند.</span>`}</div>` : ""}</div>`;
  }

  if (tab === "tasks") {
    html += `<div class="panel"><div class="panel-head"><h4>وظایف پروژه</h4>${can("tasks.manage") ? `<button class="btn primary sm" data-action="new-task" data-project-id="${p.id}">+ وظیفه جدید برای این پروژه</button>` : ""}</div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>عنوان</th><th>مجری</th><th>ارجاع‌دهنده</th><th>اولویت</th><th>مهلت</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody>` +
      (d.tasks.length ? d.tasks.map((t) => `<tr><td class="wrap"><b>${esc(t.title)}</b></td><td>${esc(t.assignee_name)}</td><td>${esc(t.creator_name)}</td><td>${pill(LABELS.priority[t.priority] || t.priority, LABELS.priorityClass[t.priority])}</td><td>${faDate(t.due_date)}</td><td>${taskStatusPill(t.status)}</td>
        <td><button class="btn sm ghost" data-action="open-task" data-id="${t.id}">مشاهده</button></td></tr>`).join("") : emptyRow(7, "وظیفه‌ای برای این پروژه ثبت نشده است.")) +
      `</tbody></table></div></div>`;
  }

  if (tab === "finance") {
    if (!canAny(["finance.view", "finance.manage"])) html += `<div class="alert warn">شما به اسناد مالی دسترسی ندارید.</div>`;
    else {
      let invoices = [], payments = [];
      try { [invoices, payments] = await Promise.all([GET(`/api/invoices?projectId=${p.id}`), GET(`/api/payments?projectId=${p.id}`)]); }
      catch (e) { html += `<div class="alert bad">${esc(e.message)}</div>`; }
      html += `<div class="panel"><div class="panel-head"><h4>فاکتورها و پیش‌فاکتورهای پروژه</h4><span>${faDigits(invoices.length)} سند</span></div>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>شماره</th><th>نوع</th><th>تاریخ</th><th>مشتری</th><th>مبلغ</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody>` +
        (invoices.length ? invoices.map((i) => `<tr><td>${esc(i.number || "—")}</td><td>${esc(LABELS.docType[i.doc_type])}</td><td>${faDate(i.invoice_date)}</td><td>${esc(i.customer_name)}</td><td>${money(i.total)}</td><td>${invoiceStatusPill(i.status)}</td><td><button class="btn sm ghost" data-action="open-invoice" data-id="${i.id}">مشاهده</button></td></tr>`).join("") : emptyRow(7)) +
        `</tbody></table></div></div>
        <div class="panel"><div class="panel-head"><h4>دریافت‌ها و پرداخت‌های پروژه</h4><span>${faDigits(payments.length)} سند</span></div>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>تاریخ</th><th>نوع</th><th>طرف حساب</th><th>روش</th><th>مبلغ</th><th>توضیحات</th></tr></thead><tbody>` +
        (payments.length ? payments.map((x) => `<tr><td>${faDate(x.payment_date)}</td><td>${x.direction === "in" ? pill("دریافت", "good") : pill("پرداخت", "bad")}</td><td>${esc(x.customer_name || x.person_name || "—")}</td><td>${esc(LABELS.method[x.method] || x.method)}${x.method === "cheque" ? ` ${pill(LABELS.chequeStatus[x.cheque_status] || "", LABELS.chequeClass[x.cheque_status])}` : ""}</td><td>${money(x.amount)}</td><td class="wrap">${esc(x.description || "—")}${x.voided_at ? ` ${pill("ابطال‌شده", "bad")}` : ""}</td></tr>`).join("") : emptyRow(6)) +
        `</tbody></table></div></div>`;
    }
  }

  if (tab === "history") {
    html += `<div class="panel"><div class="panel-head"><h4>تاریخچه رویدادهای پروژه</h4><span>${faDigits(d.history.length)} رویداد اخیر</span></div>` +
      (d.history.length ? d.history.map((h) => `<div class="list-line"><span><b>${esc(LABELS.projectEvent[h.event_type] || h.event_type)}</b> — ${esc(historyText(h))}<br><small class="muted">${esc(h.user_name || "سیستم")}</small></span><small class="muted">${faDateTime(h.created_at)}</small></div>`).join("") : `<div class="muted">رویدادی ثبت نشده است.</div>`) + `</div>`;
  }

  if (tab === "chat") {
    html += `<div class="two-col"><div class="panel"><div class="panel-head"><h4>گفتگوی تیم پروژه</h4><span>امکان اشاره با @ برای اعضای تیم</span></div>
      <div class="chat-list" id="chatList">${d.messages.length ? d.messages.map((m) => `<div class="chat-msg ${Number(m.user_id) === Number(state.user.id) ? "mine" : ""}"><div class="meta"><b>${esc(m.user_name || "کاربر")}</b><span>${faDateTime(m.created_at)}</span></div>${esc(m.body).replace(/\n/g, "<br>")}${(m.mentions || []).length ? `<div style="margin-top:5px">${m.mentions.map((uid) => { const u = d.team.find((t) => Number(t.id) === Number(uid)); return pill("@" + (u ? u.full_name : "کاربر " + uid), "info"); }).join("")}</div>` : ""}</div>`).join("") : `<div class="muted">هنوز پیامی ثبت نشده است.</div>`}</div>
      ${p.isTeam ? `<form id="msgForm"><label class="field">پیام جدید<textarea name="body" id="msgBody" required maxlength="2000" placeholder="متن پیام..."></textarea></label>
        <div class="field" style="margin-top:8px">اشاره به اعضای تیم (اختیاری)<div class="chips-list">${d.team.map((u) => `<label class="chip"><input type="checkbox" name="mentions" value="${u.id}"> ${esc(u.full_name)}</label>`).join("")}</div></div>
        <div class="dialog-actions" style="justify-content:flex-start"><button class="btn primary" type="submit">ارسال پیام</button></div></form>` : `<div class="alert warn">فقط مسئول یا اعضای تیم پروژه می‌توانند پیام ارسال کنند.</div>`}
    </div>
    <div class="panel"><div class="panel-head"><h4>پیوست‌ها و تصاویر</h4><span>حداکثر ۳ مگابایت برای هر فایل</span></div>
      ${d.attachments.length ? d.attachments.map((a) => `<div class="list-line"><span><b>${esc(a.title || a.file_name)}</b><br><small class="muted">${esc(a.file_name)} • ${faDigits(Math.ceil(num(a.size_bytes) / 1024))} کیلوبایت • ${esc(a.user_name || "")} • ${faDateTime(a.created_at)}</small></span>
        <span><a class="btn sm ghost" href="/api/projects/${p.id}/attachments/${a.id}/download" target="_blank" rel="noopener">دانلود</a>${canManage || Number(a.user_id) === Number(state.user.id) ? ` <button class="btn sm danger" data-proj-del-att="${a.id}">حذف</button>` : ""}</span></div>`).join("") : `<div class="muted">پیوستی ثبت نشده است.</div>`}
      ${p.isTeam ? `<div class="form-grid" style="margin-top:14px"><label class="field">عنوان پیوست<input id="attTitle" maxlength="190" placeholder="اختیاری"></label><label class="field">انتخاب فایل<input type="file" id="attFile"></label>
        <div class="field wide"><button type="button" class="btn primary sm" id="attBtn">بارگذاری فایل</button></div></div>` : ""}
    </div></div>`;
  }

  setTimeout(() => bindProjectDetail(p, canManage), 0);
  return html;
}

function bindProjectDetail(p, canManage) {
  const id = p.id;
  const msgForm = $("#msgForm");
  if (msgForm) msgForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(msgForm);
    const body = String(fd.get("body") || "").trim();
    const mentions = $$("input[name=mentions]:checked", msgForm).map((el) => Number(el.value));
    if (!body) return toast("متن پیام را وارد کنید.", "error");
    try { await POST(`/api/projects/${id}/messages`, { body, mentions }); toast("پیام ارسال شد."); renderPage(); }
    catch (err) { toast(err.message, "error"); }
  });
  const addC = $("#addCustomerBtn");
  if (addC) addC.addEventListener("click", async () => {
    const customerId = Number($("#addCustomerSel").value);
    if (!customerId) return toast("مشتری را انتخاب کنید.", "error");
    try { await POST(`/api/projects/${id}/customers`, { customerId }); toast("مشتری به پروژه اضافه شد."); renderPage(); }
    catch (e) { toast(e.message, "error"); }
  });
  const addU = $("#addUserBtn");
  if (addU) addU.addEventListener("click", async () => {
    const userId = Number($("#addUserSel").value);
    if (!userId) return toast("کاربر را انتخاب کنید.", "error");
    try { await POST(`/api/projects/${id}/users`, { userId }); toast("کاربر به تیم اضافه شد."); renderPage(); }
    catch (e) { toast(e.message, "error"); }
  });
  $$("[data-proj-remove-customer]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("این مشتری از پروژه حذف شود؟")) return;
    try { await DEL(`/api/projects/${id}/customers/${b.dataset.projRemoveCustomer}`); toast("مشتری از پروژه حذف شد."); renderPage(); }
    catch (e) { toast(e.message, "error"); }
  }));
  $$("[data-proj-remove-user]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("این کاربر از تیم پروژه حذف شود؟")) return;
    try { await DEL(`/api/projects/${id}/users/${b.dataset.projRemoveUser}`); toast("کاربر از تیم حذف شد."); renderPage(); }
    catch (e) { toast(e.message, "error"); }
  }));
  $$("[data-proj-del-att]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("این پیوست حذف شود؟")) return;
    try { await DEL(`/api/projects/${id}/attachments/${b.dataset.projDelAtt}`); toast("پیوست حذف شد."); renderPage(); }
    catch (e) { toast(e.message, "error"); }
  }));
  const attBtn = $("#attBtn");
  if (attBtn) attBtn.addEventListener("click", async () => {
    const fileInput = $("#attFile");
    const file = fileInput && fileInput.files && fileInput.files[0];
    if (!file) return toast("فایلی انتخاب نشده است.", "error");
    if (file.size > 3 * 1024 * 1024) return toast("حجم فایل نباید بیشتر از ۳ مگابایت باشد.", "error");
    attBtn.disabled = true;
    try {
      const dataBase64 = await fileToBase64(file);
      await POST(`/api/projects/${id}/attachments`, { fileName: file.name, mimeType: file.type || "application/octet-stream", title: ($("#attTitle") || {}).value || "", dataBase64 });
      toast("فایل با موفقیت پیوست شد."); renderPage();
    } catch (e) { toast(e.message, "error"); attBtn.disabled = false; }
  });
  const chatList = $("#chatList");
  if (chatList) chatList.scrollTop = chatList.scrollHeight;
}
