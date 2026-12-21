const $ = (s) => document.querySelector(s);
const state = { user: null, page: "dashboard", customers: [], projects: [], transactions: [], dialog: null };
const money = (n) => new Intl.NumberFormat("fa-IR").format(Number(n || 0)) + " تومان";
const date = (v) => v ? new Date(v).toLocaleDateString("fa-IR") : "—";
const escapeHtml = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function api(url, options = {}) {
  const response = await fetch(url, { credentials: "same-origin", headers: { "Content-Type": "application/json", ...(options.headers || {}) }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "خطا در ارتباط با سرور");
  return data;
}
function showNotice(message, error = false) {
  const el = $("#notice"); el.textContent = message; el.classList.toggle("error", error); el.classList.remove("hidden");
  window.setTimeout(() => el.classList.add("hidden"), 5500);
}
function setView(loggedIn) {
  $("#loginView").classList.toggle("hidden", loggedIn);
  $("#appView").classList.toggle("hidden", !loggedIn);
}
async function boot() {
  try {
    const result = await api("/api/auth/me");
    if (result.user) { state.user = result.user; $("#userName").textContent = result.user.fullName || result.user.username; setView(true); await renderPage(); }
    else setView(false);
  } catch (error) { setView(false); $("#loginError").textContent = error.message; }
}
$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault(); $("#loginError").textContent = "";
  const form = new FormData(e.currentTarget);
  try {
    const result = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ username: form.get("username"), password: form.get("password") }) });
    state.user = result.user; $("#userName").textContent = result.user.fullName || result.user.username; setView(true); await renderPage();
  } catch (error) { $("#loginError").textContent = error.message; }
});
$("#logoutBtn").addEventListener("click", async () => { await api("/api/auth/logout", { method: "POST" }); state.user = null; setView(false); });
$("#menuBtn").addEventListener("click", () => $("#sidebar").classList.toggle("open"));
document.querySelectorAll(".nav-item").forEach(btn => btn.addEventListener("click", () => { state.page = btn.dataset.page; $("#sidebar").classList.remove("open"); renderPage(); }));
$("#closeDialog").addEventListener("click", closeDialog); $("#cancelDialog").addEventListener("click", closeDialog);
function closeDialog() { $("#recordDialog").close(); state.dialog = null; }
function pageHeading(title, subtitle, button = "") { return `<div class="page-heading"><div><h3>${title}</h3><p>${subtitle}</p></div>${button}</div>`; }
function table(headers, rows, empty = "هنوز اطلاعاتی ثبت نشده است.") {
  return `<div class="table-wrap"><table class="data-table"><thead><tr>${headers.map(h=>`<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.length ? rows.join("") : `<tr><td colspan="${headers.length}" class="empty">${empty}</td></tr>`}</tbody></table></div>`;
}
async function renderPage() {
  const pages = { dashboard:"داشبورد", customers:"مشتریان", projects:"پروژه‌های فیبر", finance:"امور مالی", inventory:"انبار و کالا", team:"همکاران و اکیپ‌ها", reports:"گزارش‌ها" };
  $("#pageTitle").textContent = pages[state.page] || "داشبورد";
  document.querySelectorAll(".nav-item").forEach(b => b.classList.toggle("active", b.dataset.page === state.page));
  const host = $("#pageContent"); host.innerHTML = '<div class="panel">در حال دریافت اطلاعات…</div>';
  try {
    if (state.page === "dashboard") await renderDashboard(host);
    else if (state.page === "customers") await renderCustomers(host);
    else if (state.page === "projects") await renderProjects(host);
    else if (state.page === "finance") await renderFinance(host);
    else host.innerHTML = pageHeading(pages[state.page], "این بخش در مرحله بعدی توسعه فعال می‌شود.") + '<div class="panel muted">ساختار اطلاعات این بخش در پایگاه داده آماده شده است. امکانات عملیاتی آن را در گام بعد اضافه می‌کنیم.</div>';
  } catch (error) { host.innerHTML = '<div class="panel error"></div>'; host.querySelector(".error").textContent = error.message; }
}
async function renderDashboard(host) {
  const d = await api("/api/dashboard");
  const stats = [
    ["مشتریان فعال", d.customers, "♙", "ثبت‌شده در سیستم"],
    ["کل پروژه‌ها", d.projects, "⌂", `${new Intl.NumberFormat("fa-IR").format(d.activeProjects)} پروژه در حال اجرا`],
    ["دریافتی‌ها", money(d.income), "↙", "جمع تراکنش‌های درآمدی"],
    ["هزینه‌ها", money(d.expense), "↗", "جمع تراکنش‌های هزینه‌ای"]
  ];
  host.innerHTML = `
    <div class="page-heading"><div><h3>خلاصه وضعیت مجموعه</h3><p>نمای کلی فعالیت‌ها و وضعیت مالی نتکده</p></div><span class="pill good">سیستم آماده ثبت اطلاعات</span></div>
    <div class="stats-grid">${stats.map(s=>`<div class="stat-card"><div class="stat-top"><span>${s[0]}</span><span class="stat-icon">${s[2]}</span></div><div class="stat-value">${s[1]}</div><div class="stat-foot">${s[3]}</div></div>`).join("")}</div>
    <div class="two-col"><div class="panel"><div class="panel-head"><h4>آخرین گردش‌های مالی</h4><span>۶ مورد اخیر</span></div>${table(["شرح","مشتری","نوع","مبلغ"],d.recent.map(x=>`<tr><td>${escapeHtml(x.description)}</td><td>${escapeHtml(x.customer_name||"—")}</td><td><span class="pill ${["income","customer_payment"].includes(x.type)?"good":"warn"}">${typeLabel(x.type)}</span></td><td>${money(x.amount)}</td></tr>`))}</div>
    <div class="panel"><div class="panel-head"><h4>دسترسی سریع</h4><span>عملیات پرکاربرد</span></div><div class="quick-grid"><button class="quick-action" data-go="customers"><b>＋ ثبت مشتری</b><small>ایجاد پرونده مشترک جدید</small></button><button class="quick-action" data-go="projects"><b>＋ پروژه جدید</b><small>تعریف پروژه ساختمانی</small></button><button class="quick-action" data-go="finance"><b>⇄ ثبت تراکنش</b><small>دریافت یا پرداخت وجه</small></button><button class="quick-action" data-go="inventory"><b>▤ انبار</b><small>مدیریت اقلام مصرفی</small></button></div><div class="stat-foot" style="margin-top:18px">خالص گردش ثبت‌شده: <b>${money(d.net)}</b></div></div></div>`;
  host.querySelectorAll("[data-go]").forEach(b=>b.addEventListener("click",()=>{state.page=b.dataset.go;renderPage();}));
}
function typeLabel(type) { return ({income:"درآمد",expense:"هزینه",customer_payment:"دریافت از مشتری",supplier_payment:"پرداخت به تأمین‌کننده"})[type] || type; }
async function renderCustomers(host) {
  state.customers = await api("/api/customers");
  host.innerHTML = pageHeading("مدیریت مشتریان", "پرونده مستقل هر مشترک و گردش حساب اختصاصی او.", '<button class="btn primary" id="addBtn">＋ ثبت مشتری جدید</button>') +
    '<div class="toolbar"><input id="searchBox" class="search" placeholder="جستجو بر اساس نام یا شماره تماس…"></div><div class="table-panel" id="tableHost"></div>';
  const draw = (q="") => { const rows=state.customers.filter(c=>(c.full_name+" "+(c.phone||"")).toLowerCase().includes(q.toLowerCase())).map(c=>`<tr><td><b>${escapeHtml(c.full_name)}</b></td><td>${escapeHtml(c.phone||"—")}</td><td>${escapeHtml(c.address||"—")}</td><td class="${Number(c.balance)>=0?"balance-positive":"balance-negative"}">${money(c.balance)}</td><td><span class="pill good">فعال</span></td></tr>`); $("#tableHost").innerHTML=table(["نام مشتری","شماره تماس","نشانی","مانده گردش ثبت‌شده","وضعیت"],rows); };
  draw(); $("#searchBox").addEventListener("input",e=>draw(e.target.value)); $("#addBtn").addEventListener("click",()=>openDialog("ثبت مشتری جدید",[{name:"fullName",label:"نام و نام خانوادگی",required:true,wide:true},{name:"phone",label:"شماره تماس"},{name:"address",label:"نشانی",wide:true},{name:"notes",label:"توضیحات",type:"textarea",wide:true}],async v=>{await api("/api/customers",{method:"POST",body:JSON.stringify(v)});showNotice("مشتری با موفقیت ثبت شد.");await renderPage();}));
}
async function renderProjects(host) {
  state.projects = await api("/api/projects");
  host.innerHTML = pageHeading("پروژه‌های فیبر نوری", "هر ساختمان یک پروژه اجرایی است و مشترکان، حساب مستقل خودشان را دارند.", '<button class="btn primary" id="addBtn">＋ تعریف پروژه</button>') +
    '<div class="table-panel" id="tableHost"></div>';
  const rows=state.projects.map(p=>`<tr><td><b>${escapeHtml(p.title)}</b></td><td>${escapeHtml(p.location||"—")}</td><td>${new Intl.NumberFormat("fa-IR").format(p.member_count)}</td><td><span class="pill ${p.status==="in_progress"?"good":""}">${({planned:"برنامه‌ریزی‌شده",in_progress:"در حال اجرا",completed:"تکمیل‌شده",cancelled:"لغوشده"})[p.status]}</span></td><td>${date(p.start_date)}</td></tr>`);
  $("#tableHost").innerHTML=table(["عنوان پروژه","موقعیت","تعداد مشترک","وضعیت","تاریخ شروع"],rows);
  $("#addBtn").addEventListener("click",()=>openDialog("تعریف پروژه جدید",[{name:"title",label:"عنوان پروژه / ساختمان",required:true,wide:true},{name:"location",label:"آدرس یا موقعیت",wide:true},{name:"startDate",label:"تاریخ شروع",type:"date"},{name:"notes",label:"توضیحات",type:"textarea",wide:true}],async v=>{await api("/api/projects",{method:"POST",body:JSON.stringify(v)});showNotice("پروژه با موفقیت ایجاد شد.");await renderPage();}));
}
async function renderFinance(host) {
  state.transactions=await api("/api/transactions");
  host.innerHTML=pageHeading("امور مالی", "ثبت دریافت و پرداخت‌ها؛ هر تراکنش می‌تواند به مشتری و پروژه متصل شود.", '<button class="btn primary" id="addBtn">＋ ثبت تراکنش</button>') + '<div class="table-panel" id="tableHost"></div>';
  const rows=state.transactions.map(t=>`<tr><td>${date(t.transaction_date)}</td><td>${escapeHtml(t.description)}</td><td>${escapeHtml(t.customer_name||"—")}</td><td>${escapeHtml(t.project_title||"—")}</td><td><span class="pill ${["income","customer_payment"].includes(t.type)?"good":"warn"}">${typeLabel(t.type)}</span></td><td><b>${money(t.amount)}</b></td></tr>`);
  $("#tableHost").innerHTML=table(["تاریخ","شرح","مشتری","پروژه","نوع","مبلغ"],rows);
  $("#addBtn").addEventListener("click",()=>openDialog("ثبت تراکنش مالی",[{name:"type",label:"نوع تراکنش",type:"select",required:true,options:[["income","درآمد"],["expense","هزینه"],["customer_payment","دریافت از مشتری"],["supplier_payment","پرداخت به تأمین‌کننده"]]},{name:"amount",label:"مبلغ (تومان)",type:"number",required:true},{name:"date",label:"تاریخ",type:"date",required:true},{name:"customerId",label:"شناسه مشتری (اختیاری)",type:"number"},{name:"projectId",label:"شناسه پروژه (اختیاری)",type:"number"},{name:"description",label:"شرح تراکنش",required:true,wide:true}],async v=>{await api("/api/transactions",{method:"POST",body:JSON.stringify(v)});showNotice("تراکنش ثبت شد.");await renderPage();}));
}
function openDialog(title, fields, onSave) {
  state.dialog=onSave; $("#dialogTitle").textContent=title;
  $("#dialogFields").innerHTML=fields.map(f=>{const wide=f.wide?"wide":"";let control="";
    if(f.type==="textarea") control=`<textarea name="${f.name}" ${f.required?"required":""}></textarea>`;
    else if(f.type==="select") control=`<select name="${f.name}" ${f.required?"required":""}>${f.options.map(o=>`<option value="${o[0]}">${o[1]}</option>`).join("")}</select>`;
    else control=`<input name="${f.name}" type="${f.type||"text"}" ${f.required?"required":""} ${f.type==="number"?'min="0" step="0.01"':""}>`;
    return `<label class="field ${wide}">${f.label}${control}</label>`;
  }).join("");
  $("#recordDialog").showModal();
}
$("#recordForm").addEventListener("submit",async e=>{e.preventDefault();if(!state.dialog)return;const values=Object.fromEntries(new FormData(e.currentTarget).entries());try{await state.dialog(values);closeDialog();}catch(error){showNotice(error.message,true);}});
boot();
