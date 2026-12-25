/* Customers page + customer form + customer detail + record access */
"use strict";

PAGES.customers = async () => {
  const f = state.customerFilters;
  const qs = new URLSearchParams();
  if (f.q) qs.set("q", f.q);
  if (f.tag) qs.set("tag", f.tag);
  const [customers, tags] = await Promise.all([GET(`/api/customers?${qs.toString()}`), GET("/api/tags?scope=customer").catch(() => [])]);
  const canManage = can("customers.manage");
  const canAccessAdmin = canManage || can("users.manage");

  let html = `<div class="page-heading"><div><h3>مشتریان</h3><p>پرونده‌های مشتریان، مانده حساب، برچسب‌ها و سطح دسترسی کاربران</p></div>
    <div class="head-actions">
      <button class="btn ghost" data-action="export-excel" data-type="customers" data-q="${esc(f.q)}" data-tag="${esc(f.tag)}">خروجی اکسل</button>
      ${can("tags.manage") ? `<button class="btn ghost" data-action="manage-tags" data-scope="customer">برچسب‌ها</button>` : ""}
      ${canAccessAdmin ? `<button class="btn ghost" data-action="bulk-access" data-scope="customer">دسترسی گروهی با برچسب</button>` : ""}
      ${canManage ? `<button class="btn primary" data-action="new-customer">+ مشتری جدید</button>` : ""}
    </div></div>
    <form class="toolbar" id="customerFilterForm">
      <input class="search" type="text" name="q" placeholder="جستجو: نام، شرکت، تلفن، موقعیت..." value="${esc(f.q)}">
      <select name="tag">${opt("", "همه برچسب‌ها", f.tag)}${tags.map((t) => opt(t.id, t.title, f.tag)).join("")}</select>
      <button class="btn ghost" type="submit">جستجو</button>
    </form>
    <div class="table-panel"><div class="table-wrap"><table class="data-table">
    <thead><tr><th>نام مشتری</th><th>نوع</th><th>تلفن</th><th>بازاریاب</th><th>برچسب‌ها</th><th>پروژه‌ها</th><th>مانده حساب</th><th>عملیات</th></tr></thead><tbody>`;
  if (!customers.length) html += emptyRow(8, "مشتری‌ای یافت نشد. اگر مشتری جدید ثبت کرده‌اید ممکن است به آن دسترسی نداشته باشید.");
  for (const c of customers) {
    html += `<tr>
      <td class="wrap"><a href="#" data-action="open-customer" data-id="${c.id}"><b>${esc(c.full_name)}</b></a>${c.representative_name ? `<br><small class="muted">نماینده: ${esc(c.representative_name)}</small>` : ""}</td>
      <td>${pill(LABELS.personType[c.customer_type] || "حقیقی")}</td>
      <td>${esc(c.phone || "—")}</td>
      <td>${esc(c.marketer_name || "—")}</td>
      <td class="wrap">${tagsHtml(c.tags)}</td>
      <td>${faDigits(c.projects_count)}</td>
      <td class="${c.balance < 0 ? "balance-negative" : c.balance > 0 ? "balance-positive" : ""}" title="${c.balance < 0 ? "ما به این مشتری بدهکاریم" : c.balance > 0 ? "این مشتری به ما بدهکار است" : ""}"><b>${signedMoney(c.balance)}</b></td>
      <td><button class="btn sm ghost" data-action="open-customer" data-id="${c.id}">مشاهده</button> ${canManage ? `<button class="btn sm ghost" data-action="edit-customer" data-id="${c.id}">ویرایش</button>` : ""}</td></tr>`;
  }
  html += `</tbody></table></div></div>`;
  setTimeout(() => {
    const form = $("#customerFilterForm");
    if (form) form.addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      state.customerFilters = { q: String(fd.get("q") || "").trim(), tag: String(fd.get("tag") || "") };
      renderPage();
    });
  }, 0);
  return html;
};

ACTIONS["new-customer"] = () => openCustomerForm(null);
ACTIONS["edit-customer"] = async (el) => {
  try { const data = await GET(`/api/customers/${el.dataset.id}`); openCustomerForm(data); }
  catch (e) { toast(e.message, "error"); }
};

async function openCustomerForm(data) {
  const c = data ? data.customer : null;
  const selectedTags = data ? (data.tags || []).map((t) => t.id) : [];
  const [tags, marketers] = await Promise.all([
    GET("/api/tags?scope=customer").catch(() => []),
    GET("/api/lookups/persons?role=marketer").catch(() => [])
  ]);
  const type = c ? c.customer_type : "natural";
  const html = `<div class="form-grid">
    <label class="field">نوع مشتری<select name="customerType" id="custTypeSel">${opt("natural", "شخص حقیقی", type)}${opt("legal", "شخص حقوقی (شرکت)", type)}</select></label>
    <label class="field" id="fullNameField">نام و نام خانوادگی *<input name="fullName" value="${esc(c ? (c.customer_type === "natural" ? c.full_name : "") : "")}" maxlength="190"></label>
    <label class="field" id="companyField">نام شرکت *<input name="companyName" value="${esc(c && c.customer_type === "legal" ? c.company_name || c.full_name : "")}" maxlength="190"></label>
    <label class="field" id="repField">نام نماینده شرکت<input name="representativeName" value="${esc(c ? c.representative_name || "" : "")}" maxlength="190"></label>
    <label class="field">تلفن<input name="phone" value="${esc(c ? c.phone || "" : "")}" maxlength="30"></label>
    <label class="field">بازاریاب (اختیاری)<select name="marketerId">${opt("", "بدون بازاریاب", c ? c.marketer_id || "" : "")}${marketers.map((m) => opt(m.id, m.full_name, c ? c.marketer_id : "" )).join("")}</select></label>
    <label class="field wide">آدرس<textarea name="address" maxlength="500">${esc(c ? c.address || "" : "")}</textarea></label>
    <label class="field">موقعیت / منطقه<input name="location" value="${esc(c ? c.location || "" : "")}" maxlength="255"></label>
    <label class="field wide">یادداشت<input name="notes" value="${esc(c ? c.notes || "" : "")}" maxlength="2000"></label>
    <div class="field wide">برچسب‌ها${checkListHtml("tagIds", tags, selectedTags)}</div>
  </div>`;
  openModal({
    title: c ? `ویرایش مشتری: ${c.full_name}` : "ثبت مشتری جدید", html, wide: true, submitText: c ? "ذخیره تغییرات" : "ثبت مشتری",
    onMount(form) {
      const sel = form.querySelector("#custTypeSel");
      const sync = () => {
        const legal = sel.value === "legal";
        form.querySelector("#fullNameField").classList.toggle("hidden", legal);
        form.querySelector("#companyField").classList.toggle("hidden", !legal);
        form.querySelector("#repField").classList.toggle("hidden", !legal);
      };
      sel.addEventListener("change", sync); sync();
    },
    async onSubmit(fd) {
      const payload = {
        customerType: fd.get("customerType"), fullName: fd.get("fullName"), companyName: fd.get("companyName"),
        representativeName: fd.get("representativeName"), phone: fd.get("phone"), address: fd.get("address"),
        location: fd.get("location"), notes: fd.get("notes"),
        marketerId: fd.get("marketerId") ? Number(fd.get("marketerId")) : null,
        tagIds: checkedValues(document.getElementById("modalForm"), "tagIds")
      };
      if (c) await PUT(`/api/customers/${c.id}`, payload); else await POST("/api/customers", payload);
      closeModal(); toast(c ? "اطلاعات مشتری به‌روزرسانی شد." : "مشتری جدید ثبت شد.");
      await renderPage();
    }
  });
}

ACTIONS["open-customer"] = (el) => openCustomerDetail(Number(el.dataset.id));

async function openCustomerDetail(id) {
  let data;
  try { data = await GET(`/api/customers/${id}`); } catch (e) { toast(e.message, "error"); return; }
  const c = data.customer;
  const st = data.statement;
  const canManage = can("customers.manage");
  const canAccess = canManage || can("users.manage");
  let users = [];
  if (canAccess) users = await lookup("users", true).catch(() => []);
  const accessIds = data.accessUsers.map((u) => Number(u.id));
  const usersToAdd = users.filter((u) => !accessIds.includes(Number(u.id)));

  const entries = st.entries.length ? st.entries.map((e) => `<tr>
      <td>${faDate(e.date)}</td><td class="wrap">${esc(e.description)}${e.kind === "payment" && e.cheque_status ? ` ${pill(LABELS.chequeStatus[e.cheque_status] || e.cheque_status, LABELS.chequeClass[e.cheque_status])}` : ""}</td>
      <td>${esc(e.project_title || "—")}</td><td>${e.debit ? money(e.debit) : "—"}</td><td class="balance-positive">${e.credit ? money(e.credit) : "—"}</td><td>${balanceHtml(e.balance)}</td></tr>`).join("") : emptyRow(6, "گردش حسابی ثبت نشده است.");

  const html = `
    <div class="hero"><div><h3>${esc(c.full_name)} ${pill(LABELS.personType[c.customer_type] || "حقیقی")} ${Number(c.is_active) ? "" : pill("غیرفعال", "bad")}</h3>
      <div class="muted">${esc(c.phone || "بدون تلفن")} • ${esc(c.address || "بدون آدرس")}${c.location ? ` • ${esc(c.location)}` : ""}</div></div>
      <div class="head-actions">${canManage ? `<button class="btn primary" data-action="edit-customer" data-id="${c.id}">ویرایش مشتری</button>` : ""}</div></div>
    ${data.tags.length ? `<div style="margin-bottom:12px">${tagsHtml(data.tags)}</div>` : ""}
    ${c.notes ? `<div class="alert info">یادداشت: ${esc(c.notes)}</div>` : ""}
    <div class="mini-stats">
      <div class="mini-stat"><small>جمع فاکتورهای فروش</small><b>${money(st.invoicedTotal)}</b></div>
      <div class="mini-stat"><small>جمع دریافتی معتبر</small><b class="balance-positive">${money(st.receivedTotal)}</b></div>
      <div class="mini-stat"><small>مانده حساب ${st.balance < 0 ? "(بدهی ما به مشتری)" : st.balance > 0 ? "(بدهی مشتری به ما)" : ""}</small>${balanceHtml(st.balance)}</div>
      <div class="mini-stat"><small>چک‌های در انتظار وصول</small><b>${money(st.pendingChequesTotal)}</b></div>
    </div>
    <div class="kv" style="margin-bottom:14px">
      <div><b>بازاریاب</b>${esc(data.marketer ? data.marketer.full_name : "—")}</div>
      <div><b>نماینده شرکت</b>${esc(c.representative_name || "—")}</div>
    </div>
    <div class="panel-head"><h4>گردش حساب (صورتحساب)</h4><span>فاکتورها و دریافت‌های معتبر به ترتیب تاریخ</span></div>
    <div class="table-wrap" style="margin-bottom:16px"><table class="data-table"><thead><tr><th>تاریخ</th><th>شرح</th><th>پروژه</th><th>بدهکار (فاکتور)</th><th>بستانکار (دریافت)</th><th>مانده (منفی قرمز = بدهی ما به مشتری)</th></tr></thead><tbody>${entries}</tbody></table></div>
    <div class="panel-head"><h4>پروژه‌های مشتری</h4><span>${faDigits(data.projects.length)} پروژه</span></div>
    <div class="table-wrap" style="margin-bottom:16px"><table class="data-table"><thead><tr><th>پروژه</th><th>وضعیت</th><th>فروش پروژه</th><th>دریافتی پروژه</th><th>مانده پروژه</th></tr></thead><tbody>
      ${data.projects ? "" : ""}${data.projects && data.projects.length ? data.projects.map((p) => `<tr class="clickable" data-action="open-project-from-modal" data-id="${p.id}"><td class="wrap"><b>${esc(p.title)}</b></td><td>${projectStatusPill(p)}</td><td>${money(p.project_invoiced)}</td><td>${money(p.project_received)}</td><td>${balanceHtml(p.project_balance)}</td></tr>`).join("") : emptyRow(5, "این مشتری در پروژه‌ای عضو نیست.")}
    </tbody></table></div>
    ${canAccess ? `<div class="panel-head"><h4>دسترسی کاربران به این پرونده</h4><span>کاربران بدون مجوز «مشاهده همه مشتریان» فقط با دسترسی صریح این مشتری را می‌بینند</span></div>
      <div style="margin-bottom:16px">
        ${data.accessUsers.length ? data.accessUsers.map((u) => `<span class="chip" style="display:inline-flex;margin:2px">${esc(u.full_name)} <button type="button" class="btn sm danger" data-revoke-access="${u.id}" style="padding:2px 7px">حذف</button></span>`).join(" ") : `<div class="muted">هنوز کاربری دسترسی صریح ندارد (مدیران همیشه دسترسی دارند).</div>`}
        <div class="toolbar" style="margin-top:10px">
          <select id="grantAccessUser">${optionsFrom(usersToAdd, "id", "full_name", "", "افزودن دسترسی برای کاربر...")}</select>
          <button type="button" class="btn primary sm" id="grantAccessBtn">اعطای دسترسی</button>
        </div>
      </div>` : ""}`;
  openModal({
    title: "پرونده مشتری", wide: true, html,
    onMount(form) {
      const grantBtn = form.querySelector("#grantAccessBtn");
      if (grantBtn) grantBtn.addEventListener("click", async () => {
        const userId = Number(form.querySelector("#grantAccessUser").value);
        if (!userId) return toast("کاربر را انتخاب کنید.", "error");
        try { await POST(`/api/customers/${id}/access`, { userId }); toast("دسترسی اعطا شد."); openCustomerDetail(id); }
        catch (e) { toast(e.message, "error"); }
      });
      $$("[data-revoke-access]", form).forEach((b) => b.addEventListener("click", async () => {
        try { await DEL(`/api/customers/${id}/access/${b.dataset.revokeAccess}`); toast("دسترسی کاربر حذف شد."); openCustomerDetail(id); }
        catch (e) { toast(e.message, "error"); }
      }));
    }
  });
}

ACTIONS["open-project-from-modal"] = (el) => { closeModal(); state.projectView = Number(el.dataset.id); state.projTab = "overview"; navigate("projects", { projectId: Number(el.dataset.id) }); };

ACTIONS["bulk-access"] = (el) => openBulkAccessModal(el.dataset.scope);

async function openBulkAccessModal(scope) {
  const isCustomer = scope === "customer";
  const [tags, users] = await Promise.all([
    GET(`/api/tags?scope=${scope}`).catch(() => []),
    GET("/api/lookups/users").catch(() => [])
  ]);
  const html = `
    <div class="alert info">با انتخاب یک برچسب و چند کاربر، دسترسی به همه ${isCustomer ? "مشتریان" : "پروژه‌های"} دارای آن برچسب به‌صورت یکجا اعطا یا سلب می‌شود.</div>
    <div class="form-grid">
      <label class="field wide">برچسب *<select name="tagId" required>${optionsFrom(tags, "id", "title", "", "انتخاب برچسب")}</select></label>
      <label class="field">عملیات<select name="action">${opt("grant", "اعطای دسترسی", "grant")}${opt("revoke", "سلب دسترسی", "revoke")}</select></label>
      <div class="field wide">کاربران *${checkListHtml("userIds", users, [], "full_name")}</div>
    </div>`;
  openModal({
    title: `دسترسی گروهی ${isCustomer ? "مشتریان" : "پروژه‌ها"} بر اساس برچسب`, html, wide: true, submitText: "اعمال",
    async onSubmit(fd, form) {
      const tagId = Number(fd.get("tagId"));
      const userIds = checkedValues(form, "userIds");
      if (!tagId) throw new Error("برچسب را انتخاب کنید.");
      if (!userIds.length) throw new Error("حداقل یک کاربر را انتخاب کنید.");
      const res = await POST(`/api/${isCustomer ? "customers" : "projects"}/bulk-access`, { tagId, userIds, action: fd.get("action") });
      closeModal();
      const count = isCustomer ? res.customers : res.projects;
      toast(`${fd.get("action") === "revoke" ? "سلب" : "اعطای"} دسترسی برای ${faDigits(count)} مورد و ${faDigits(userIds.length)} کاربر انجام شد.`);
      renderPage();
    }
  });
}
