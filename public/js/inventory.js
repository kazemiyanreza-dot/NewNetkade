/* Inventory + Users pages */
"use strict";

PAGES.inventory = async () => {
  const canManage = can("inventory.manage");
  let products = [], units = [], movements = [];
  try {
    [products, units, movements] = await Promise.all([
      GET("/api/products?includeInactive=1"), GET("/api/units"), GET("/api/inventory/movements")
    ]);
  } catch (e) {
    return `<div class="panel">${errorPanel(e)}</div>`;
  }
  let html = `<div class="page-heading"><div><h3>انبار و کالا</h3><p>تعریف کالا و خدمت، موجودی، ورود کالا، اصلاح موجودی و گردش انبار</p></div>
    <div class="head-actions">
      ${canManage ? `<button class="btn ghost" data-action="manage-units">واحدهای اندازه‌گیری</button><button class="btn primary" data-action="new-product">+ کالا / خدمت جدید</button>` : ""}
    </div></div>
    ${products.some((p) => p.low_stock && p.is_active) ? `<div class="alert warn">کالاهای زیر به حداقل موجودی رسیده‌اند یا موجودی منفی دارند: ${products.filter((p) => p.low_stock && p.is_active).map((p) => `<b>${esc(p.name)}</b> (${fmt(p.stock)})`).join("، ")}</div>` : ""}
    <div class="table-panel"><div class="table-wrap"><table class="data-table">
    <thead><tr><th>نام</th><th>کد (SKU)</th><th>نوع</th><th>واحد</th><th>قیمت خرید</th><th>قیمت فروش</th><th>موجودی</th><th>حداقل موجودی</th><th>وضعیت</th>${canManage ? "<th>عملیات</th>" : ""}</tr></thead><tbody>`;
  if (!products.length) html += emptyRow(canManage ? 10 : 9, "کالا یا خدمتی تعریف نشده است.");
  for (const p of products) {
    html += `<tr>
      <td class="wrap"><b>${esc(p.name)}</b></td><td>${esc(p.sku || "—")}</td>
      <td>${p.product_type === "service" ? pill("خدمت", "info") : pill("کالا")}</td><td>${esc(p.unit_title || p.unit || "—")}</td>
      <td>${money(p.purchase_price)}</td><td>${money(p.sale_price)}</td>
      <td><b class="${p.low_stock ? "balance-negative" : "balance-positive"}">${fmt(p.stock)}</b>${p.low_stock ? ` ${pill("کم‌موجود", "bad")}` : ""}</td>
      <td>${fmt(p.min_stock)}</td>
      <td>${Number(p.is_active) ? pill("فعال", "good") : pill("غیرفعال")}</td>
      ${canManage ? `<td><button class="btn sm ghost" data-action="stock-in" data-id="${p.id}">ورود موجودی</button> <button class="btn sm ghost" data-action="adjust-stock" data-id="${p.id}">اصلاح</button> <button class="btn sm ghost" data-action="edit-product" data-id="${p.id}">ویرایش</button></td>` : ""}</tr>`;
  }
  html += `</tbody></table></div></div>
    <div class="panel"><div class="panel-head"><h4>گردش انبار</h4><span>خروج کالا فقط از طریق صدور فاکتور فروش انجام می‌شود</span></div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>تاریخ</th><th>نوع</th><th>کالا / خدمت</th><th>تعداد</th><th>قیمت واحد</th><th>پروژه</th><th>فاکتور</th><th>شخص</th><th>توضیحات</th><th>ثبت‌کننده</th></tr></thead><tbody>`;
  if (!movements.length) html += emptyRow(10, "گردشی ثبت نشده است.");
  for (const m of movements) {
    const typeCls = m.movement_type === "in" ? "good" : m.movement_type === "out" ? "bad" : "warn";
    const signed = m.movement_type === "out" ? `−${fmt(m.quantity)}` : m.movement_type === "adjustment" ? `${m.quantity > 0 ? "+" : ""}${fmt(m.quantity)}` : `+${fmt(m.quantity)}`;
    html += `<tr><td>${faDate(m.movement_date)}</td><td>${pill(LABELS.movement[m.movement_type] || m.movement_type, typeCls)}${m.reference_type === "invoice_cancel" ? ` ${pill("ابطال فاکتور", "warn")}` : ""}</td>
      <td class="wrap">${esc(m.product_name)}</td><td class="${m.movement_type === "out" || m.quantity < 0 ? "balance-negative" : "balance-positive"}"><b>${signed}</b> ${esc(m.product_unit || "")}</td>
      <td>${money(m.unit_cost)}</td><td>${esc(m.project_title || "—")}</td><td>${esc(m.invoice_number || "—")}</td><td>${esc(m.person_name || "—")}</td><td class="wrap">${esc(m.description || "—")}</td><td>${esc(m.created_by_name || "—")}</td></tr>`;
  }
  html += `</tbody></table></div></div>`;
  state.inventoryCache = { products, units };
  return html;
};

ACTIONS["new-product"] = () => openProductForm(null);
ACTIONS["edit-product"] = async (el) => {
  const list = await GET("/api/products?includeInactive=1");
  const p = list.find((x) => Number(x.id) === Number(el.dataset.id));
  if (!p) return toast("کالا پیدا نشد.", "error");
  openProductForm(p);
};

async function openProductForm(p) {
  const units = await GET("/api/units").catch(() => []);
  const html = `<div class="form-grid">
    <label class="field wide">نام کالا یا خدمت *<input name="name" required maxlength="190" value="${esc(p ? p.name : "")}"></label>
    <label class="field">کد کالا (SKU)<input name="sku" maxlength="80" value="${esc(p ? p.sku || "" : "")}"></label>
    <label class="field">نوع<select name="productType">${opt("good", "کالا", p ? p.product_type : "good")}${opt("service", "خدمت", p ? p.product_type : "good")}</select></label>
    <label class="field">واحد اندازه‌گیری<select name="unitId">${opt("", "— انتخاب واحد —", p ? p.unit_id || "" : "")}${units.map((u) => opt(u.id, u.title, p ? p.unit_id : "")).join("")}</select></label>
    <label class="field">قیمت خرید (تومان)<input type="number" name="purchasePrice" step="0.01" min="0" value="${p ? p.purchase_price : 0}"></label>
    <label class="field">قیمت فروش (تومان)<input type="number" name="salePrice" step="0.01" min="0" value="${p ? p.sale_price : 0}"></label>
    <label class="field">حداقل موجودی (هشدار کمبود)<input type="number" name="minStock" step="0.001" min="0" value="${p ? p.min_stock : 0}"></label>
    <label class="field" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="isActive" ${!p || Number(p.is_active) ? "checked" : ""} style="width:auto"> فعال</label>
  </div>
  <div class="alert info" style="margin-top:8px">موجودی اولیه از طریق «ورود موجودی» در صفحه انبار ثبت می‌شود. قیمت خرید هنگام ورود موجودی نیز به‌روزرسانی می‌شود.</div>`;
  openModal({
    title: p ? `ویرایش: ${p.name}` : "تعریف کالا یا خدمت جدید", html, wide: true, submitText: p ? "ذخیره تغییرات" : "ثبت کالا / خدمت",
    async onSubmit(fd) {
      const payload = {
        name: fd.get("name"), sku: fd.get("sku"), productType: fd.get("productType"),
        unitId: fd.get("unitId") ? Number(fd.get("unitId")) : null,
        purchasePrice: Number(fd.get("purchasePrice") || 0), salePrice: Number(fd.get("salePrice") || 0),
        minStock: Number(fd.get("minStock") || 0), isActive: fd.get("isActive") === "on"
      };
      if (p) await PUT(`/api/products/${p.id}`, payload); else await POST("/api/products", payload);
      closeModal(); toast(p ? "کالا/خدمت ویرایش شد." : "کالا/خدمت جدید ثبت شد."); navigate("inventory");
    }
  });
}

ACTIONS["stock-in"] = async (el) => {
  const id = Number(el.dataset.id);
  let products = [], persons = [], projects = [];
  try {
    [products, persons, projects] = await Promise.all([
      GET("/api/products?includeInactive=1"),
      GET("/api/lookups/persons?role=supplier").catch(() => []),
      GET("/api/lookups/projects").catch(() => [])
    ]);
  } catch (_) { /* ignore */ }
  const p = products.find((x) => Number(x.id) === id);
  if (!p) return toast("کالا پیدا نشد.", "error");
  const html = `<div class="alert info">ورود موجودی برای: <b>${esc(p.name)}</b> • موجودی فعلی: ${fmt(p.stock)} ${esc(p.unit_title || p.unit || "")}</div>
  <div class="form-grid">
    <label class="field">تعداد ورودی *<input type="number" name="quantity" step="0.001" min="0.001" required></label>
    <label class="field">قیمت خرید هر واحد (تومان)<input type="number" name="unitCost" step="0.01" min="0" value="${p.purchase_price}"></label>
    <label class="field">تاریخ ورود<input type="date" name="movementDate" value="${todayStr()}"></label>
    <label class="field">تأمین‌کننده (اختیاری)<select name="personId">${optionsFrom(persons, "id", "full_name", "", "بدون تأمین‌کننده")}</select></label>
    <label class="field">پروژه مرتبط (اختیاری)<select name="projectId"><option value="">بدون پروژه</option>${projects.map((pr) => opt(pr.id, `${pr.title}${pr.code ? ` (${pr.code})` : ""}`, "")).join("")}</select></label>
    <label class="field">توضیحات<input type="text" name="description" maxlength="500" placeholder="ورود به انبار"></label>
  </div>`;
  openModal({
    title: "ورود کالا به انبار", html, wide: true, submitText: "ثبت ورودی انبار",
    async onSubmit(fd) {
      await POST(`/api/products/${id}/stock-in`, {
        quantity: Number(fd.get("quantity")), unitCost: Number(fd.get("unitCost") || 0), movementDate: fd.get("movementDate"),
        personId: fd.get("personId") ? Number(fd.get("personId")) : null, projectId: fd.get("projectId") ? Number(fd.get("projectId")) : null,
        description: fd.get("description")
      });
      closeModal(); toast("ورود کالا به انبار ثبت شد."); navigate("inventory");
    }
  });
};

ACTIONS["adjust-stock"] = async (el) => {
  const id = Number(el.dataset.id);
  const products = await GET("/api/products?includeInactive=1");
  const projects = await GET("/api/lookups/projects").catch(() => []);
  const p = products.find((x) => Number(x.id) === id);
  if (!p) return toast("کالا پیدا نشد.", "error");
  const html = `<div class="alert info">اصلاح موجودی: <b>${esc(p.name)}</b> • موجودی فعلی: ${fmt(p.stock)}</div>
  <div class="form-grid">
    <label class="field">مقدار اصلاح (مثبت = افزایش، منفی = کاهش) *<input type="number" name="quantity" step="0.001" required></label>
    <label class="field">تاریخ اصلاح<input type="date" name="movementDate" value="${todayStr()}"></label>
    <label class="field">پروژه مرتبط (اختیاری)<select name="projectId"><option value="">بدون پروژه</option>${projects.map((pr) => opt(pr.id, `${pr.title}${pr.code ? ` (${pr.code})` : ""}`, "")).join("")}</select></label>
    <label class="field">دلیل اصلاح<input type="text" name="description" maxlength="500" placeholder="مثلاً: شمارش انبار، ضایعات..."></label>
  </div>`;
  openModal({
    title: "اصلاح موجودی انبار", html, wide: true, submitText: "ثبت اصلاح",
    async onSubmit(fd) {
      await POST(`/api/products/${id}/adjust`, {
        quantity: Number(fd.get("quantity")), movementDate: fd.get("movementDate"), description: fd.get("description"),
        projectId: fd.get("projectId") ? Number(fd.get("projectId")) : null
      });
      closeModal(); toast("اصلاح موجودی ثبت شد."); navigate("inventory");
    }
  });
};

ACTIONS["manage-units"] = async () => {
  const open = async () => {
    let units = [];
    try { units = await GET("/api/units"); } catch (e) { return toast(e.message, "error"); }
    const html = `<div class="alert info">واحدهای اندازه‌گیری در تعریف کالا و خدمات استفاده می‌شوند.</div>
      <div class="toolbar"><input type="text" id="newUnitTitle" placeholder="عنوان واحد جدید (مثلاً: متر مربع)" style="flex:1"><button type="button" class="btn primary" id="addUnitBtn">افزودن واحد</button></div>
      <div>${units.map((u) => `<span class="chip" style="display:inline-flex;margin:3px">${esc(u.title)}</span>`).join("")}</div>`;
    openModal({
      title: "واحدهای اندازه‌گیری", html,
      onMount(form) {
        const add = async () => {
          const title = form.querySelector("#newUnitTitle").value.trim();
          if (!title) return toast("عنوان واحد را وارد کنید.", "error");
          try { await POST("/api/units", { title }); toast("واحد ثبت شد."); await open(); } catch (e) { toast(e.message, "error"); }
        };
        form.querySelector("#addUnitBtn").addEventListener("click", add);
        form.querySelector("#newUnitTitle").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
      }
    });
  };
  open();
};

/* --------------------------------- Users --------------------------------- */
PAGES.users = async () => {
  const [users, perms] = await Promise.all([GET("/api/users"), GET("/api/permissions")]);
  const permTitle = new Map(perms.map((p) => [p.code, p.title]));
  let html = `<div class="page-heading"><div><h3>کاربران و مجوزها</h3><p>ایجاد کاربر، تعیین نقش، مجوزهای عملیاتی و وضعیت فعال/غیرفعال</p></div>
    <div class="head-actions"><button class="btn primary" data-action="new-user">+ کاربر جدید</button></div></div>
    <div class="alert info">نقش «مدیر سیستم» به همه بخش‌ها دسترسی کامل دارد. برای سایر کاربران، مجوزهای عملیاتی و دسترسی به مشتریان/پروژه‌های خاص (از صفحه همان مشتری/پروژه یا دسترسی گروهی با برچسب) تعیین می‌شود.</div>
    <div class="table-panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>نام</th><th>نام کاربری</th><th>نقش</th><th>وضعیت</th><th>مجوزها</th><th>عملیات</th></tr></thead><tbody>`;
  if (!users.length) html += emptyRow(6);
  for (const u of users) {
    html += `<tr><td class="wrap"><b>${esc(u.full_name)}</b></td><td>${esc(u.username)}</td><td>${pill(LABELS.role[u.role] || u.role)}</td>
      <td>${Number(u.is_active) ? pill("فعال", "good") : pill("غیرفعال", "bad")}</td>
      <td class="wrap">${u.isAdmin ? pill("دسترسی کامل مدیر", "good") : (u.permissions.length ? u.permissions.map((c) => pill(permTitle.get(c) || c, "info")).join("") : `<span class="muted">بدون مجوز عملیاتی</span>`)}</td>
      <td><button class="btn sm ghost" data-action="edit-user" data-id="${u.id}">ویرایش</button></td></tr>`;
  }
  html += `</tbody></table></div></div>`;
  state.usersCache = { users, perms };
  return html;
};

ACTIONS["new-user"] = async () => {
  const perms = await GET("/api/permissions");
  openUserForm(null, perms);
};
ACTIONS["edit-user"] = async (el) => {
  const [users, perms] = await Promise.all([GET("/api/users"), GET("/api/permissions")]);
  const u = users.find((x) => Number(x.id) === Number(el.dataset.id));
  if (!u) return toast("کاربر پیدا نشد.", "error");
  openUserForm(u, perms);
};

function openUserForm(u, perms) {
  const sections = {};
  for (const p of perms) { if (!sections[p.section]) sections[p.section] = []; sections[p.section].push(p); }
  const selected = u ? u.permissions : [];
  const html = `<div class="form-grid">
    <label class="field">نام و نام خانوادگی *<input name="fullName" required maxlength="160" value="${esc(u ? u.full_name : "")}"></label>
    <label class="field">نام کاربری ${u ? "" : "*"}<input name="username" ${u ? "disabled" : "required"} maxlength="80" value="${esc(u ? u.username : "")}" pattern="[a-zA-Z0-9_.\\-]{3,80}"></label>
    <label class="field">${u ? "رمز عبور جدید (اختیاری)" : "رمز عبور *"}<input type="password" name="password" ${u ? "" : "required"} minlength="8" autocomplete="new-password" placeholder="حداقل ۸ کاراکتر"></label>
    <label class="field">نقش<select name="role">${Object.entries(LABELS.role).map(([k, v]) => opt(k, v, u ? u.role : "operator")).join("")}</select></label>
    <label class="field" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="isActive" ${!u || Number(u.is_active) ? "checked" : ""} style="width:auto"> حساب فعال است</label>
  </div>
  <div class="alert info" style="margin-top:10px">نقش «مدیر سیستم» همه مجوزها را دارد. برای سایر نقش‌ها مجوزهای زیر را انتخاب کنید:</div>
  ${Object.entries(sections).map(([sec, list]) => `<div class="field" style="margin-bottom:10px"><b>${esc(LABELS.section[sec] || sec)}</b>${checkListHtml("permissionCodes", list, selected, "title", "code")}</div>`).join("")}`;

  openModal({
    title: u ? `ویرایش کاربر: ${u.full_name}` : "ایجاد کاربر جدید", wide: true, html, submitText: u ? "ذخیره تغییرات" : "ایجاد کاربر",
    async onSubmit(fd, form) {
      const role = fd.get("role");
      const permissionCodes = role === "admin" ? [] : $$('input[name="permissionCodes"]:checked', form).map((el) => el.value);
      const payload = { fullName: fd.get("fullName"), role, isActive: fd.get("isActive") === "on", permissionCodes };
      if (u) {
        if (fd.get("password")) payload.password = fd.get("password");
        await PUT(`/api/users/${u.id}`, payload);
      } else {
        payload.username = fd.get("username"); payload.password = fd.get("password");
        await POST("/api/users", payload);
      }
      closeModal(); toast(u ? "کاربر ویرایش شد." : "کاربر جدید ایجاد شد."); navigate("users");
    }
  });
}
