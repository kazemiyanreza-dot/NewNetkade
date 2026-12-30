/* Dashboard + Reports pages */
"use strict";

const DASH_ICONS = {
  customers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9"/></svg>',
  projects: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>',
  inbox: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1Z"/></svg>',
  wallet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M2 10h20"/><path d="M6 14.5h4"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M3 7l6 6 4-4 8 8"/><path d="M17 17h4v-4"/></svg>',
  up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M3 17l6-6 4 4 8-8"/><path d="M17 7h4v4"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>',
  box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M21 8 12 3 3 8v8l9 5 9-5Z"/><path d="m3 8 9 5 9-5"/><path d="M12 13v8"/></svg>'
};

PAGES.dashboard = async () => {
  const d = await GET("/api/dashboard");
  const f = d.financial;
  const inv = d.inventory;
  let html = `<div class="page-heading">
    <div><h3>نمای کلی امروز</h3><p>امروز ${faDate(d.date)} • ${state.user.isAdmin ? "شما به همه بخش‌ها دسترسی دارید." : "دسترسی‌های شما بر اساس مجوزهای تعیین‌شده است."}</p></div>
    <div class="head-actions">${can("tasks.manage") ? `<button class="btn primary" data-action="new-task">+ وظیفه جدید</button>` : ""}${can("customers.manage") ? `<button class="btn ghost" data-action="new-customer">+ مشتری جدید</button>` : ""}</div></div>`;

  html += `<div class="stats-grid">
    ${statCard("مشتریان فعال", faDigits(d.customers), "پرونده‌های قابل مشاهده شما", DASH_ICONS.customers)}
    ${statCard("پروژه‌های فعال", faDigits(d.activeProjects), `${faDigits(d.archivedProjects)} بایگانی‌شده • ${faDigits(d.projects)} کل`, DASH_ICONS.projects)}
    ${statCard("وظایف باز من", faDigits(d.myOpenTasks), `${faDigits(d.tasks.overdue)} مورد معوق در ${d.tasks.scope === "all" ? "کل مجموعه" : "کارتابل شما"}`, DASH_ICONS.inbox, d.tasks.overdue ? "warn" : "")}
    ${f ? statCard("مطالبات از مشتریان", money(f.receivables), `کل فروش ${money(f.invoiced)}`, DASH_ICONS.wallet, "info") : statCard("گردش مالی", "—", "دسترسی به بخش مالی ندارید", DASH_ICONS.wallet)}
  </div>`;

  html += `<div class="two-col">
    <div class="panel">
      <div class="panel-head"><h4>کارتابل من</h4><button class="btn sm ghost" data-action="goto" data-page="inbox">مشاهده کارتابل</button></div>
      <div class="mini-stats">
        <div class="mini-stat"><small>وظایف باز من</small><b>${faDigits(d.myOpenTasks)}</b></div>
        <div class="mini-stat"><small>در حال انجام</small><b>${faDigits(d.tasks.inProgress)}</b></div>
        <div class="mini-stat"><small>معوق</small><b class="${d.tasks.overdue ? "balance-negative" : ""}">${faDigits(d.tasks.overdue)}</b></div>
        <div class="mini-stat"><small>انجام‌شده (کل)</small><b>${faDigits(d.tasks.done)}</b></div>
      </div>`;

  if (d.myRecentTasks && d.myRecentTasks.length) {
    html += `<div class="table-wrap"><table class="data-table"><thead><tr><th>عنوان</th><th>مشتری / پروژه</th><th>اولویت</th><th>مهلت</th><th>وضعیت</th></tr></thead><tbody>` +
      d.myRecentTasks.map((t) => `<tr class="clickable" data-action="open-task" data-id="${t.id}">
        <td class="wrap"><b>${esc(t.title)}</b></td>
        <td>${esc(t.customer_name || "—")} / ${esc(t.project_title || "—")}</td>
        <td>${pill(LABELS.priority[t.priority] || t.priority, LABELS.priorityClass[t.priority])}</td>
        <td>${faDate(t.due_date)}</td><td>${taskStatusPill(t.status)}</td></tr>`).join("") + `</tbody></table></div>`;
  } else html += `<div class="muted">وظیفه‌ای برای شما ثبت نشده است.</div>`;

  html += `</div>
    <div class="panel"><div class="panel-head"><h4>دسترسی سریع</h4></div><div class="quick-grid">
    ${can("finance.manage") ? `<button class="quick-action" data-action="new-invoice" data-type="proforma"><b>پیش‌فاکتور جدید</b><small>ثبت پیش‌فاکتور بدون اثر انبار و بدهی</small></button>` : ""}
    ${can("finance.manage") ? `<button class="quick-action" data-action="new-invoice" data-type="sales"><b>فاکتور فروش جدید</b><small>صدور فاکتور، کاهش انبار و ثبت بدهی</small></button>` : ""}
    ${can("finance.manage") ? `<button class="quick-action" data-action="new-payment" data-dir="in"><b>ثبت دریافت</b><small>دریافت وجه از مشتری (نقد، چک، کارت...)</small></button>` : ""}
    ${can("finance.manage") ? `<button class="quick-action" data-action="new-payment" data-dir="out"><b>ثبت پرداخت</b><small>پرداخت به پیمانکار یا تأمین‌کننده</small></button>` : ""}
    ${can("projects.manage") ? `<button class="quick-action" data-action="new-project"><b>پروژه جدید</b><small>ایجاد پروژه و اتصال مشتریان و تیم</small></button>` : ""}
    ${can("inventory.manage") ? `<button class="quick-action" data-action="new-product"><b>کالا / خدمت جدید</b><small>تعریف کالا یا خدمت در انبار</small></button>` : ""}
  </div></div></div>`;

  if (f) {
    html += `<div class="stats-grid">
      ${statCard("دریافتی این ماه", money(f.receivedThisMonth), "وجه دریافت‌شده از مشتریان", DASH_ICONS.down, "good")}
      ${statCard("پرداختی این ماه", money(f.paidThisMonth), "پرداخت به پیمانکاران و تأمین‌کنندگان", DASH_ICONS.up, "bad")}
      ${statCard("وظایف در حال انجام", faDigits(d.tasks.inProgress), `${faDigits(d.tasks.pending)} مورد در انتظار/جدید`, DASH_ICONS.clock)}
      ${statCard("واحدهای کم‌موجودی", inv ? faDigits(inv.lowStock) : "—", inv ? `ارزش تقریبی انبار: ${money(inv.stockValue)}` : "دسترسی انبار ندارید", DASH_ICONS.box, inv && inv.lowStock ? "warn" : "")}
    </div>`;
  }

  if (f && f.recentPayments && f.recentPayments.length) {
    html += `<div class="panel"><div class="panel-head"><h4>آخرین اسناد مالی</h4><button class="btn sm ghost" data-action="goto" data-page="finance" data-tab="payments">مشاهده همه</button></div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>تاریخ</th><th>نوع</th><th>طرف حساب</th><th>روش</th><th>مبلغ</th><th>توضیحات</th></tr></thead><tbody>` +
      f.recentPayments.map((p) => `<tr><td>${faDate(p.payment_date)}</td><td>${p.direction === "in" ? pill("دریافت", "good") : pill("پرداخت", "bad")}</td>
        <td>${esc(p.customer_name || p.person_name || "—")}</td><td>${esc(LABELS.method[p.method] || p.method)}</td><td><b>${p.direction === "out" ? "−" + money(p.amount) : money(p.amount)}</b></td><td class="wrap">${esc(p.description || "—")}</td></tr>`).join("") + `</tbody></table></div></div>`;
  }
  return html;
};

ACTIONS["goto"] = (el) => {
  if (el.dataset.page === "finance" && el.dataset.tab) state.financeTab = el.dataset.tab;
  if (el.dataset.page === "projects") state.projectView = null;
  navigate(el.dataset.page);
};

/* --------------------------------- Reports --------------------------------- */
PAGES.reports = async () => {
  const qs = new URLSearchParams();
  if (state.reportRange.from) qs.set("from", state.reportRange.from);
  if (state.reportRange.to) qs.set("to", state.reportRange.to);
  const [r, ts] = await Promise.all([
    GET(`/api/reports/summary?${qs.toString()}`),
    GET(`/api/tasks/report/stats?${qs.toString()}`).catch(() => null)
  ]);
  const f = r.financial;
  const rangeLabel = (r.from || r.to) ? `بازه ${r.from ? faDate(r.from) : "ابتدا"} تا ${r.to ? faDate(r.to) : "اکنون"}` : "کل دوره‌ها";
  const expAttrs = `data-from="${esc(r.from || "")}" data-to="${esc(r.to || "")}"`;
  let html = `<div class="page-heading"><div><h3>گزارش‌های مدیریتی</h3><p>${rangeLabel} • گزارش‌های مالی، سود پروژه‌ها، بدهی مشتریان، انبار و عملکرد کارکنان</p></div>
    <div class="head-actions"><button class="btn primary" data-action="export-excel" data-type="reports" ${expAttrs}>خروجی اکسل گزارش جامع (چند شیت)</button></div></div>
  <form id="reportFilter" class="toolbar">
    <label class="muted">از تاریخ</label>${jInput("from", state.reportRange.from, 'style="width:120px"')}
    <label class="muted">تا تاریخ</label>${jInput("to", state.reportRange.to, 'style="width:120px"')}
    <button class="btn primary" type="submit">اعمال فیلتر</button>
    <button class="btn ghost" type="button" id="reportClear">حذف فیلتر</button>
    <span class="muted">تاریخ‌ها شمسی هستند؛ خروجی اکسل همه بخش‌ها با تاریخ شمسی ارائه می‌شود.</span>
  </form>`;

  html += `<div class="stats-grid">
    ${statCard("فروش (فاکتور صادرشده)", money(f.invoiced), `${faDigits(f.invoiceCount)} فاکتور در بازه`, DASH_ICONS.wallet, "info")}
    ${statCard("دریافتی", money(f.received), "وجه دریافت‌شده در بازه", DASH_ICONS.down, "good")}
    ${statCard("پرداختی", "−" + money(f.paidOut), "پرداخت به اشخاص در بازه", DASH_ICONS.up, "bad")}
    ${statCard("خالص جریان نقدی", money(f.netCash), `کل مطالبات تاکنون: ${money(f.receivablesAllTime)}`, DASH_ICONS.customers)}
  </div>`;

  html += `<div class="two-col"><div class="panel"><div class="panel-head"><h4>روند ۶ ماه اخیر (شمسی)</h4><span>فروش / دریافت / پرداخت <button class="btn sm ghost" data-action="export-excel" data-type="monthly">خروجی اکسل</button></span></div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>ماه</th><th>فروش</th><th>دریافتی</th><th>پرداختی</th></tr></thead><tbody>` +
    f.monthly.map((m) => `<tr><td><b>${esc(m.label || jalaliMonthLabel(m.month))}</b></td><td>${money(m.invoiced)}</td><td class="balance-positive">${money(m.received)}</td><td>−${money(m.paidOut)}</td></tr>`).join("") +
    `</tbody></table></div></div>
    <div class="panel"><div class="panel-head"><h4>تفکیک روش‌های پرداخت</h4><span>در بازه انتخابی <button class="btn sm ghost" data-action="export-excel" data-type="methods" ${expAttrs}>خروجی اکسل</button></span></div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>روش</th><th>نوع</th><th>تعداد</th><th>مبلغ</th></tr></thead><tbody>` +
    (f.byMethod.length ? f.byMethod.map((m) => `<tr><td>${esc(LABELS.method[m.method] || m.method)}</td><td>${m.direction === "in" ? pill("دریافت", "good") : pill("پرداخت", "bad")}</td><td>${faDigits(m.count)}</td><td>${m.direction === "out" ? "−" : ""}${money(m.total)}</td></tr>`).join("") : emptyRow(4)) +
    `</tbody></table></div></div></div>`;

  html += `<div class="panel"><div class="panel-head"><h4>سودآوری پروژه‌ها</h4><span>فروش − پرداخت‌های پروژه − بهای تمام‌شده کالای فروش‌رفته <button class="btn sm ghost" data-action="export-excel" data-type="project-profit">خروجی اکسل</button></span></div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>کد</th><th>پروژه</th><th>مسئول</th><th>وضعیت</th><th>فروش</th><th>دریافتی</th><th>پرداختی پروژه</th><th>بهای کالا</th><th>سود</th></tr></thead><tbody>` +
    (r.projects.length ? r.projects.map((p) => `<tr><td>${esc(p.code || "—")}</td><td class="wrap"><b>${esc(p.title)}</b></td><td>${esc(p.manager_name || "—")}</td><td>${projectStatusPill(p)}</td>
      <td>${money(p.revenue)}</td><td>${money(p.collected)}</td><td>−${money(p.out_payments)}</td><td>${money(p.cogs)}</td><td class="${p.profit >= 0 ? "balance-positive" : "balance-negative"}"><b>${signedMoney(p.profit)}</b></td></tr>`).join("") : emptyRow(9)) +
    `</tbody></table></div></div>`;

  html += `<div class="two-col"><div class="panel"><div class="panel-head"><h4>بدهی مشتریان (مانده حساب)</h4><span>فاکتورهای فروش منهای دریافتی معتبر • منفی قرمز = بدهی ما به مشتری <button class="btn sm ghost" data-action="export-excel" data-type="customers-balance">خروجی اکسل</button></span></div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>مشتری</th><th>تلفن</th><th>فروش</th><th>دریافتی</th><th>مانده</th></tr></thead><tbody>` +
    (r.customers.length ? r.customers.map((c) => `<tr><td class="wrap">${esc(c.full_name)}</td><td>${esc(c.phone || "—")}</td><td>${money(c.invoiced)}</td><td class="balance-positive">${money(c.received)}</td><td>${balanceHtml(c.balance)}</td></tr>`).join("") : emptyRow(5, "همه مشتریان تسویه هستند.")) +
    `</tbody></table></div></div>
    <div class="panel"><div class="panel-head"><h4>وضعیت انبار</h4><span>موجودی و ارزش ریالی <button class="btn sm ghost" data-action="export-excel" data-type="inventory">خروجی اکسل</button></span></div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>کالا / خدمت</th><th>واحد</th><th>موجودی</th><th>حداقل</th><th>قیمت خرید</th><th>ارزش موجودی</th></tr></thead><tbody>` +
    (r.inventory.length ? r.inventory.map((p) => `<tr><td class="wrap">${esc(p.name)} ${p.low_stock ? pill("کم‌موجود", "bad") : ""}</td><td>${esc(p.unit_title || "—")}</td><td>${fmt(p.stock)}</td><td>${fmt(p.min_stock)}</td><td>${money(p.purchase_price)}</td><td>${money(p.stock_value)}</td></tr>`).join("") : emptyRow(6)) +
    `</tbody></table></div></div></div>`;

  if (ts) {
    html += `<div class="panel"><div class="panel-head"><h4>عملکرد کارکنان در وظایف</h4><span>${rangeLabel} <button class="btn sm ghost" data-action="export-excel" data-type="tasks" data-scope="all" ${expAttrs}>خروجی اکسل وظایف</button></span></div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>کارمند</th><th>وظایف باز</th><th>در حال انجام</th><th>انجام‌شده</th><th>معوق</th><th>مجموع زمان صرف‌شده</th><th>میانگین زمان هر وظیفه</th></tr></thead><tbody>` +
      ts.staff.map((s) => `<tr><td><b>${esc(s.full_name)}</b></td><td>${faDigits(s.open_count)}</td><td>${faDigits(s.in_progress_count)}</td><td>${faDigits(s.done_count)}</td><td>${s.overdue_count ? pill(faDigits(s.overdue_count), "bad") : faDigits(0)}</td><td>${formatDuration(s.total_seconds)}</td><td>${formatDuration(s.avg_seconds)}</td></tr>`).join("") +
      `</tbody></table></div>
      <div class="panel-head" style="margin-top:18px"><h4>زمان‌گیرترین وظایف</h4><span>۱۰ مورد نخست</span></div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>وظیفه</th><th>مجری</th><th>پروژه</th><th>وضعیت</th><th>زمان صرف‌شده</th></tr></thead><tbody>` +
      (ts.slowest.length ? ts.slowest.map((t) => `<tr><td class="wrap">${esc(t.title)}</td><td>${esc(t.assignee_name)}</td><td>${esc(t.project_title || "—")}</td><td>${taskStatusPill(t.status)}</td><td>${formatDuration(t.seconds)}</td></tr>`).join("") : emptyRow(5, "هنوز زمان‌سنجی ثبت نشده است.")) +
      `</tbody></table></div></div>`;
  }
  setTimeout(() => {
    const form = $("#reportFilter");
    if (form) {
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        try {
          const fd = formDataWithDates(form);
          state.reportRange = { from: String(fd.get("from") || ""), to: String(fd.get("to") || "") };
          renderPage();
        } catch (err) { toast(err.message, "error"); }
      });
      $("#reportClear").addEventListener("click", () => { state.reportRange = { from: "", to: "" }; renderPage(); });
    }
  }, 0);
  return html;
};

function formatDuration(seconds) {
  const s = Math.max(0, Math.round(num(seconds)));
  if (s < 60) return `${faDigits(s)} ثانیه`;
  const totalMin = Math.floor(s / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return `${faDigits(h)} ساعت و ${faDigits(m)} دقیقه`;
  return `${faDigits(m)} دقیقه`;
}
