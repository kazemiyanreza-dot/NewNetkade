/* Tasks / Inbox */
"use strict";

PAGES.inbox = async () => {
  const f = state.taskFilters;
  const qs = new URLSearchParams({ scope: f.scope });
  if (f.status) qs.set("status", f.status);
  const tasks = await GET(`/api/tasks?${qs.toString()}`);
  const scopes = [["inbox", "کارتابل من (ارجاع به من)"], ["sent", "ارجاع‌های من"]];
  if (can("tasks.view_all")) scopes.push(["all", "همه کارتابل‌ها"]);
  let html = `<div class="page-heading"><div><h3>کارتابل و وظایف</h3><p>ارجاع کار به همکاران، پیگیری وضعیت، زمان‌سنجی و بازبینی انجام کار</p></div>
    <div class="head-actions"><button class="btn ghost" data-action="export-excel" data-type="tasks" data-scope="${esc(f.scope)}" data-status="${esc(f.status)}">خروجی اکسل</button>${can("tasks.manage") ? `<button class="btn primary" data-action="new-task">+ وظیفه جدید</button>` : ""}</div></div>
  <div class="tabs">${scopes.map(([k, l]) => `<button class="tab ${f.scope === k ? "active" : ""}" data-action="task-scope" data-scope="${k}">${esc(l)}</button>`).join("")}</div>
  <form class="toolbar" id="taskFilterForm">
    <select name="status">
      ${opt("", "همه وضعیت‌ها", f.status)}
      ${Object.entries(LABELS.taskStatus).map(([k, v]) => opt(k, v, f.status)).join("")}
    </select>
    <button class="btn ghost" type="submit">فیلتر</button>
  </form>
  <div class="table-panel"><div class="table-wrap"><table class="data-table">
  <thead><tr><th>عنوان</th><th>${f.scope === "inbox" ? "ارجاع‌دهنده" : "ارجاع‌شونده"}</th><th>مشتری / پروژه</th><th>اولویت</th><th>مهلت</th><th>وضعیت</th><th>زمان صرف‌شده</th><th>عملیات</th></tr></thead><tbody>`;

  if (!tasks.length) html += emptyRow(8, "وظیفه‌ای در این بخش وجود ندارد.");
  for (const t of tasks) {
    const open = ["new", "waiting", "in_progress", "returned"].includes(t.status);
    html += `<tr class="clickable" data-action="open-task" data-id="${t.id}">
      <td class="wrap"><b>${esc(t.title)}</b>${t.status === "new" && !t.viewed_at && t.assignee_id === state.user.id ? ` ${pill("دیده‌نشده", "info")}` : ""}${t.status === "returned" ? ` ${pill("نیاز به اصلاح", "bad")}` : ""}</td>
      <td>${esc(f.scope === "inbox" ? t.creator_name : t.assignee_name)}</td>
      <td>${esc(t.customer_name || "—")}${t.project_title ? ` / ${esc(t.project_title)}` : ""}</td>
      <td>${pill(LABELS.priority[t.priority] || t.priority, LABELS.priorityClass[t.priority])}</td>
      <td>${t.due_date ? `<span class="${t.is_overdue ? "balance-negative" : ""}">${faDate(t.due_date)}</span>${t.is_overdue ? ` ${pill("معوق", "bad")}` : ""}` : "—"}</td>
      <td>${taskStatusPill(t.status)}</td>
      <td>${formatDuration(t.duration_seconds)}</td>
      <td><button class="btn sm ghost" data-action="open-task" data-id="${t.id}">مشاهده</button></td></tr>`;
  }
  html += `</tbody></table></div></div>`;
  setTimeout(() => {
    const form = $("#taskFilterForm");
    if (form) form.addEventListener("submit", (e) => {
      e.preventDefault();
      state.taskFilters.status = String(new FormData(form).get("status") || "");
      renderPage();
    });
  }, 0);
  return html;
};

ACTIONS["task-scope"] = (el) => { state.taskFilters.scope = el.dataset.scope; renderPage(); };

ACTIONS["new-task"] = (el) => openNewTaskModal(el.dataset.projectId ? Number(el.dataset.projectId) : null, el.dataset.customerId ? Number(el.dataset.customerId) : null);

async function openNewTaskModal(presetProjectId = null, presetCustomerId = null) {
  let users = [], customers = [], projects = [];
  try {
    [users, customers, projects] = await Promise.all([
      lookup("users").catch(() => []),
      lookup("customers").catch(() => []),
      lookup("projects").catch(() => [])
    ]);
  } catch (_) { /* ignore */ }
  const html = `<div class="form-grid">
    <label class="field wide">عنوان وظیفه *<input name="title" required maxlength="190"></label>
    <label class="field wide">شرح وظیفه *<textarea name="description" required maxlength="2000"></textarea></label>
    <label class="field">ارجاع به *<select name="assigneeId" required>${optionsFrom(users, "id", "full_name", "", "انتخاب کاربر")}</select></label>
    <label class="field">اولویت<select name="priority">${opt("low", "کم")}${opt("normal", "عادی", "normal")}${opt("high", "زیاد")}${opt("urgent", "فوری")}</select></label>
    <label class="field">مهلت انجام (شمسی)${jInput("dueDate", "")}</label>
    <label class="field">مشتری مرتبط (اختیاری)<select name="customerId">${optionsFrom(customers, "id", "full_name", presetCustomerId, "بدون مشتری")}</select></label>
    <label class="field wide">پروژه مرتبط (اختیاری)<select name="projectId">${opt("", "بدون پروژه", "")}${projects.map((p) => opt(p.id, `${p.title}${p.code ? ` (${p.code})` : ""}`, presetProjectId)).join("")}</select></label>
  </div>`;
  openModal({
    title: "ایجاد و ارجاع وظیفه جدید", html, submitText: "ارجاع وظیفه",
    onMount(form) {
      if (presetProjectId) {
        const sel = form.querySelector("select[name=projectId]");
        if (sel) sel.value = String(presetProjectId);
      }
      if (presetCustomerId) {
        const sel = form.querySelector("select[name=customerId]");
        if (sel) sel.value = String(presetCustomerId);
      }
    },
    async onSubmit(fd) {
      const payload = {
        title: fd.get("title"), description: fd.get("description"), assigneeId: Number(fd.get("assigneeId")),
        priority: fd.get("priority") || "normal", dueDate: fd.get("dueDate") || null,
        customerId: fd.get("customerId") ? Number(fd.get("customerId")) : null,
        projectId: fd.get("projectId") ? Number(fd.get("projectId")) : null
      };
      const res = await POST("/api/tasks", payload);
      closeModal();
      toast("وظیفه با موفقیت ثبت و ارجاع شد.");
      if (state.page === "inbox") state.taskFilters.scope = "sent";
      await renderPage();
      await refreshBell();
      if (state.page === "inbox" || state.page === "projects") openTaskDetail(res.id);
    }
  });
}

async function openTaskDetail(id) {
  let data;
  try { data = await GET(`/api/tasks/${id}`); } catch (e) { toast(e.message, "error"); return; }
  const t = data.task;
  const isAssignee = Number(t.assignee_id) === Number(state.user.id);
  const isCreator = Number(t.created_by) === Number(state.user.id) || state.user.isAdmin;
  const open = ["new", "waiting", "in_progress", "returned"].includes(t.status);
  const history = data.history.map((h) => `<div class="list-line"><span>${esc(h.user_name || "سیستم")} — ${esc(LABELS.taskEvent?.[h.event_type] || h.event_type)}${h.from_status || h.to_status ? ` (${esc(LABELS.taskStatus[h.from_status] || h.from_status || "—")} ← ${esc(LABELS.taskStatus[h.to_status] || h.to_status || "—")})` : ""}${h.comment ? `<br><small class="muted">${esc(h.comment)}</small>` : ""}</span><small class="muted">${faDateTime(h.created_at)}</small></div>`).join("");
  const awaitingReview = t.status === "done" && !t.reviewed_at;
  const showComment = (isAssignee && open) || (isCreator && awaitingReview);
  const html = `
    <div class="hero"><div><h3>${esc(t.title)}</h3><div>${taskStatusPill(t.status)} ${pill("اولویت: " + (LABELS.priority[t.priority] || t.priority), LABELS.priorityClass[t.priority])} ${t.due_date ? pill("مهلت: " + faDate(t.due_date), t.due_date < todayStr() && open ? "bad" : "") : ""}</div></div></div>
    <div class="kv" style="margin-bottom:14px">
      <div><b>شرح وظیفه</b>${esc(t.description || "—").replace(/\n/g, "<br>")}</div>
      <div><b>ارجاع‌دهنده (بازبین)</b>${esc(t.creator_name)}</div>
      <div><b>ارجاع‌شونده (مجری)</b>${esc(t.assignee_name)}</div>
      <div><b>مشتری / پروژه</b>${esc(t.customer_name || "—")} / ${esc(t.project_title || "—")}</div>
      <div><b>تاریخ ایجاد</b>${faDateTime(t.created_at)}</div>
      <div><b>شروع کار</b>${t.started_at ? faDateTime(t.started_at) : "—"}</div>
      <div><b>پایان کار</b>${t.completed_at ? faDateTime(t.completed_at) : "—"}</div>
      <div><b>زمان صرف‌شده</b>${formatDuration(t.duration_seconds)}</div>
    </div>
    ${showComment ? `<label class="field" style="margin-bottom:12px">توضیح / گزارش انجام کار<input type="text" id="taskComment" placeholder="اختیاری (برای بازگشت برای اصلاح الزامی است)"></label>` : ""}
    <div class="dialog-actions" style="justify-content:flex-start;margin:0 0 16px">
      ${isAssignee && open ? `<button class="btn primary" data-tstatus="in_progress">شروع / ادامه کار</button><button class="btn ghost" data-tstatus="waiting">در انتظار</button><button class="btn primary" data-tstatus="done">ثبت انجام شد</button>` : ""}
      ${isCreator && awaitingReview ? `<button class="btn primary" data-review="approve">تأیید انجام</button><button class="btn warn" data-review="reopen">بازگشت برای اصلاح</button>` : ""}
      ${isCreator && !["done", "cancelled"].includes(t.status) ? `<button class="btn danger" data-cancel-task="1">لغو وظیفه</button>` : ""}
    </div>
    ${t.status === "done" && t.reviewed_at ? `<div class="alert good">این وظیفه در ${faDateTime(t.reviewed_at)} توسط بازبین بررسی شده است.</div>` : ""}
    <div class="panel-head"><h4>تاریخچه وظیفه</h4><span>${faDigits(data.history.length)} رویداد</span></div>
    <div class="panel" style="padding:8px 14px;box-shadow:none;margin-bottom:14px">${history || `<div class="muted">تاریخچه‌ای ثبت نشده است.</div>`}</div>
    <div class="panel-head"><h4>زمان‌سنجی</h4></div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>کاربر</th><th>اولین مشاهده</th><th>شروع</th><th>پایان</th><th>مدت</th></tr></thead><tbody>
      ${data.timeLogs.length ? data.timeLogs.map((l) => `<tr><td>${esc(l.user_name)}</td><td>${l.viewed_at ? faDateTime(l.viewed_at) : "—"}</td><td>${l.started_at ? faDateTime(l.started_at) : "—"}</td><td>${l.ended_at ? faDateTime(l.ended_at) : "—"}</td><td>${formatDuration(l.duration_seconds)}</td></tr>`).join("") : emptyRow(5)}</tbody></table></div>`;

  const refresh = async () => { await renderPage(); await refreshBell(); openTaskDetail(id); };
  openModal({
    title: `جزئیات وظیفه #${faDigits(t.id)}`, wide: true, html,
    onMount(form) {
      const comment = () => (form.querySelector("#taskComment") ? form.querySelector("#taskComment").value.trim() : "");
      $$("[data-tstatus]", form).forEach((b) => b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          await POST(`/api/tasks/${id}/status`, { status: b.dataset.tstatus, comment: comment() });
          toast("وضعیت وظیفه به‌روزرسانی شد."); await refresh();
        } catch (e) { toast(e.message, "error"); b.disabled = false; }
      }));
      $$("[data-review]", form).forEach((b) => b.addEventListener("click", async () => {
        const decision = b.dataset.review;
        if (decision === "reopen" && !comment()) return toast("لطفاً دلیل بازگشت وظیفه برای اصلاح را در کادر توضیح بنویسید.", "error");
        b.disabled = true;
        try {
          await POST(`/api/tasks/${id}/review`, { decision, comment: comment() });
          toast(decision === "approve" ? "انجام وظیفه تأیید شد." : "وظیفه برای اصلاح بازگردانده شد."); await refresh();
        } catch (e) { toast(e.message, "error"); b.disabled = false; }
      }));
      const cancelBtn = form.querySelector("[data-cancel-task]");
      if (cancelBtn) cancelBtn.addEventListener("click", async () => {
        if (!confirm("این وظیفه لغو شود؟")) return;
        cancelBtn.disabled = true;
        try { await POST(`/api/tasks/${id}/cancel`, { comment: comment() }); toast("وظیفه لغو شد."); await refresh(); }
        catch (e) { toast(e.message, "error"); cancelBtn.disabled = false; }
      });
    }
  });
}
ACTIONS["open-task"] = (el) => openTaskDetail(Number(el.dataset.id));
