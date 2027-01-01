/* Projects: list, form, detail (tabs: overview/customers/team/tasks/finance/history/chat) */
"use strict";

function canManageThisProject(p) { return can("projects.manage") || (p && Number(p.manager_id) === Number(state.user.id)); }

PAGES.projects = async () => {
  await loadMapTiles();
  if (state.projectView) return renderProjectDetail(state.projectView);
  const f = state.projectFilters;
  const qs = new URLSearchParams({ archived: f.archived === "archived" ? "1" : "active" });
  if (f.q) qs.set("q", f.q);
  if (f.tag) qs.set("tag", f.tag);
  const [projects, tags] = await Promise.all([GET(`/api/projects?${qs.toString()}`), GET("/api/tags?scope=project").catch(() => [])]);
  const canBulk = can("projects.manage") || can("users.manage");
  let html = `<div class="page-heading"><div><h3>پروژه‌ها</h3><p>مدیریت پروژه‌ها، مرکز مخابراتی، موقعیت روی نقشه، مشتریان، تیم، وظایف، اسناد مالی، پیوست‌ها و تاریخچه</p></div>
    <div class="head-actions">
      <button class="btn ghost" data-action="projects-map">نقشه پروژه‌ها</button>
      <button class="btn ghost" data-action="export-excel" data-type="projects" data-q="${esc(f.q)}" data-tag="${esc(f.tag)}" data-archived="${esc(f.archived)}">خروجی اکسل</button>
      ${can("tags.manage") ? `<button class="btn ghost" data-action="manage-tags" data-scope="project">برچسب‌ها</button>` : ""}
      ${canBulk ? `<button class="btn ghost" data-action="bulk-access" data-scope="project">دسترسی گروهی با برچسب</button>` : ""}
      ${can("projects.manage") ? `<button class="btn primary" data-action="new-project">+ پروژه جدید</button>` : ""}
    </div></div>
    ${tabsHtml([
      { label: "پروژه‌های فعال", active: f.archived === "active", attrs: 'data-action="project-arch-tab" data-archived="active"' },
      { label: "بایگانی پروژه‌ها", active: f.archived === "archived", attrs: 'data-action="project-arch-tab" data-archived="archived"' }
    ])}
    <form class="toolbar" id="projectFilterForm">
      <input class="search" type="text" name="q" placeholder="جستجو: عنوان، کد، مرکز مخابراتی، موقعیت..." value="${esc(f.q)}">
      <select name="tag">${opt("", "همه برچسب‌ها", f.tag)}${tags.map((t) => opt(t.id, t.title, f.tag)).join("")}</select>
      <button class="btn ghost" type="submit">جستجو</button>
    </form>
    <div class="table-panel"><div class="table-wrap"><table class="data-table">
    <thead><tr><th>کد</th><th>عنوان پروژه</th><th>مرکز مخابراتی</th><th>مسئول</th><th>وضعیت</th><th>مشتریان</th><th>تیم</th><th>وظایف باز</th><th>فروش</th><th>سود</th><th>عملیات</th></tr></thead><tbody>`;
  if (!projects.length) html += emptyRow(11, f.archived === "archived" ? "پروژه‌ای در بایگانی نیست." : "پروژه‌ای یافت نشد.");
  for (const p of projects) {
    const hasMap = p.latitude !== null && p.latitude !== undefined && p.longitude !== null && p.longitude !== undefined;
    html += `<tr>
      <td>${esc(p.code || "—")}</td>
      <td class="wrap"><a href="#" data-action="open-project" data-id="${p.id}"><b>${esc(p.title)}</b></a>${hasMap ? ` <span title="موقعیت روی نقشه ثبت شده است">📍</span>` : ""}<br>${tagsHtml(p.tags)}${p.location ? `<br><small class="muted">${esc(p.location)}</small>` : ""}</td>
      <td>${esc(p.central_office || "—")}</td>
      <td>${esc(p.manager_name || "—")}</td>
      <td>${projectStatusPill(p)}</td>
      <td>${faDigits(p.customer_count)}</td><td>${faDigits(p.team_count)}</td>
      <td>${p.open_tasks ? pill(faDigits(p.open_tasks), "info") : faDigits(0)}</td>
      <td>${money(p.invoice_total)}</td>
      <td class="${p.profit >= 0 ? "balance-positive" : "balance-negative"}">${signedMoney(p.profit)}</td>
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

/* ------------------------- Map helpers (Leaflet, local assets) ------------------------- */
const CENTRAL_OFFICES = [
  "شهید ردانی", "شهید بهشتی", "شهید قندی", "ولیعصر", "فیض", "اقابابایی", "آزادی", "خاتم الانبیا", "رجایی",
  "علامه مجلسی", "استقلال", "سجاد", "بعثت", "منتظری", "شهید کلانی", "سپاهان شهر", "چمران", "گلستان",
  "ایرانپور", "روح الامین", "مدرس", "مرکز جی", "جی", "خرازی", "سیدالشهدا"
];
const ISFAHAN_CENTER = [32.6539, 51.6660];
/* Tile source. Defaults to OpenStreetMap, then is replaced once by the server config so
   map.ir tiles are served through our own proxy and the map.ir API key stays on the server. */
const MAP_TILES = { url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", attribution: "© OpenStreetMap", maxZoom: 19, maxNativeZoom: null };
let mapTilesPromise = null;
function loadMapTiles() {
  if (!mapTilesPromise) {
    mapTilesPromise = (async () => {
      try {
        const r = await GET("/api/map/config");
        if (r && r.provider === "mapir" && r.tiles) {
          MAP_TILES.url = r.tiles;
          MAP_TILES.attribution = r.attribution || "© نقشهٔ مپ (map.ir)";
          MAP_TILES.maxZoom = Number(r.maxZoom) || 19;
          MAP_TILES.maxNativeZoom = Number(r.maxNativeZoom) || 18;
        }
      } catch (_) { /* keep the OpenStreetMap fallback */ }
    })();
  }
  return mapTilesPromise;
}
let activeMaps = [];
function cleanupMaps() {
  activeMaps.forEach((m) => { try { m.remove(); } catch (_) { /* ignore */ } });
  activeMaps = [];
}
(function attachMapCleanup() {
  const dialog = document.getElementById("modal");
  if (dialog) dialog.addEventListener("close", cleanupMaps);
})();
function createLeafletMap(el, center, zoom) {
  if (!el || typeof L === "undefined") return null;
  cleanupMaps();
  const map = L.map(el, { center, zoom, zoomControl: true, attributionControl: true });
  const tileOpts = { maxZoom: MAP_TILES.maxZoom || 19, attribution: MAP_TILES.attribution || "© OpenStreetMap" };
  if (MAP_TILES.maxNativeZoom) tileOpts.maxNativeZoom = MAP_TILES.maxNativeZoom;
  L.tileLayer(MAP_TILES.url, tileOpts).addTo(map);
  activeMaps.push(map);
  return map;
}
async function reverseGeocode(lat, lng) {
  try {
    const r = await GET(`/api/map/reverse?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`);
    return r && r.address ? String(r.address) : "";
  } catch (_) { return ""; }
}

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
  const hasLat = p && p.latitude !== null && p.latitude !== undefined;
  const hasLng = p && p.longitude !== null && p.longitude !== undefined;
  const latVal = hasLat ? String(p.latitude) : "";
  const lngVal = hasLng ? String(p.longitude) : "";
  const html = `<div class="form-grid">
    <label class="field wide">عنوان پروژه *<input name="title" required maxlength="190" value="${esc(p ? p.title : "")}"></label>
    <label class="field">مرکز مخابراتی<input name="centralOffice" list="centralOfficeList" maxlength="190" autocomplete="off" placeholder="مثلاً: شهید ردانی" value="${esc(p ? p.central_office || "" : "")}"></label>
    <label class="field">موقعیت / آدرس<input name="location" id="projLocation" maxlength="500" value="${esc(p ? p.location || "" : "")}"></label>
    <datalist id="centralOfficeList">${CENTRAL_OFFICES.map((o) => `<option value="${esc(o)}"></option>`).join("")}</datalist>
    <label class="field">مسئول پروژه<select name="managerId">${optionsFrom(users, "id", "full_name", managerId)}</select></label>
    <label class="field">تاریخ شروع (شمسی)${jInput("startDate", p ? p.start_date || "" : todayStr())}</label>
    <label class="field">تاریخ پایان (شمسی، اختیاری)${jInput("endDate", p ? p.end_date || "" : "")}</label>
    <div class="field wide">
      <b>موقعیت پروژه روی نقشه</b>
      <div class="muted" style="margin:4px 0 6px">روی نقشه کلیک کنید تا نشانگر جابه‌جا و مختصات ثبت شود. سپس با «دریافت آدرس از نقشه» آدرس به‌صورت خودکار پر می‌شود. (در صورت باز نشدن تصویر نقشه، مختصات را دستی وارد کنید.)</div>
      <div id="projectMapPicker" class="map-picker"></div>
      <div class="map-tools">
        <label>عرض جغرافیایی<input type="text" name="latitude" id="projLat" inputmode="decimal" autocomplete="off" placeholder="مثلاً 32.6539" value="${esc(latVal)}"></label>
        <label>طول جغرافیایی<input type="text" name="longitude" id="projLng" inputmode="decimal" autocomplete="off" placeholder="مثلاً 51.6660" value="${esc(lngVal)}"></label>
        <button type="button" class="btn sm ghost" id="mapReverseBtn">دریافت آدرس از نقشه</button>
        <button type="button" class="btn sm danger" id="mapClearBtn">پاک کردن موقعیت</button>
      </div>
      <div class="muted" id="mapAddressText" style="margin-top:4px"></div>
    </div>
    <label class="field wide">توضیحات<textarea name="notes" maxlength="4000">${esc(p ? p.notes || "" : "")}</textarea></label>
    <div class="field wide">برچسب‌ها${checkListHtml("tagIds", tags, tagIds)}</div>
    <div class="field">مشتریان پروژه${checkListHtml("customerIds", customers, customerIds, "full_name")}</div>
    <div class="field">اعضای تیم پروژه (دسترسی به پروژه)${checkListHtml("userIds", users, userIds, "full_name")}</div>
  </div>`;
  openModal({
    title: p ? `ویرایش پروژه: ${p.title}` : "ایجاد پروژه جدید", wide: true, html, submitText: p ? "ذخیره تغییرات" : "ایجاد پروژه",
    onMount(form) {
      const latInp = form.querySelector("#projLat"), lngInp = form.querySelector("#projLng");
      const locInp = form.querySelector("#projLocation"), addrText = form.querySelector("#mapAddressText");
      let marker = null;
      let autoAddress = "";
      const readCoords = () => {
        const lat = Number(latInp.value.trim()), lng = Number(lngInp.value.trim());
        if (!latInp.value.trim() || !lngInp.value.trim() || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
        return { lat, lng };
      };
      setTimeout(() => {
        if (form.querySelector("#projectMapPicker") !== document.querySelector("#projectMapPicker")) return; // modal replaced
        const start = readCoords();
        const map = createLeafletMap(form.querySelector("#projectMapPicker"), start ? [start.lat, start.lng] : ISFAHAN_CENTER, start ? 15 : 11);
        if (!map) { addrText.textContent = "کتابخانه نقشه بارگذاری نشد؛ مختصات را دستی وارد کنید."; return; }
        map.invalidateSize();
        const setAddrText = (t) => { addrText.textContent = t || ""; };
        const resolveAddress = async (coords, force) => {
          setAddrText("در حال دریافت آدرس از نقشه...");
          const addr = await reverseGeocode(coords.lat, coords.lng);
          if (addr) {
            setAddrText("آدرس: " + addr);
            if (force || !locInp.value.trim() || locInp.value.trim() === autoAddress.trim()) { locInp.value = addr; autoAddress = addr; }
          } else { setAddrText("آدرسی از نقشه دریافت نشد؛ می‌توانید دستی وارد کنید."); }
        };
        const place = (lat, lng, opts = {}) => {
          if (marker) marker.setLatLng([lat, lng]); else { marker = L.marker([lat, lng], { draggable: true }).addTo(map); marker.on("dragend", () => { const ll = marker.getLatLng(); setCoords(ll.lat, ll.lng, true); }); }
          if (opts.pan) map.setView([lat, lng], Math.max(map.getZoom(), 15));
          if (opts.lookup) resolveAddress({ lat, lng }, Boolean(opts.force));
        };
        const setCoords = (lat, lng, lookup, force) => {
          latInp.value = Number(lat).toFixed(6); lngInp.value = Number(lng).toFixed(6);
          place(Number(latInp.value), Number(lngInp.value), { lookup, force });
        };
        map.on("click", (e) => setCoords(e.latlng.lat, e.latlng.lng, true, false));
        if (start) place(start.lat, start.lng);
        const syncFromInputs = () => {
          const c = readCoords();
          if (c) { place(c.lat, c.lng, { pan: true }); resolveAddress(c, false); }
          else if (marker) { map.removeLayer(marker); marker = null; setAddrText(""); }
        };
        latInp.addEventListener("change", syncFromInputs);
        lngInp.addEventListener("change", syncFromInputs);
        form.querySelector("#mapReverseBtn").addEventListener("click", () => {
          const c = readCoords();
          if (!c) return toast("ابتدا نقطه‌ای روی نقشه انتخاب یا مختصات را وارد کنید.", "error");
          place(c.lat, c.lng, { pan: true });
          resolveAddress(c, true);
        });
        form.querySelector("#mapClearBtn").addEventListener("click", () => {
          latInp.value = ""; lngInp.value = "";
          if (marker) { map.removeLayer(marker); marker = null; }
          setAddrText("موقعیت پاک شد.");
        });
      }, 80);
    },
    async onSubmit(fd, form) {
      const latRaw = String(fd.get("latitude") || "").trim().replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
      const lngRaw = String(fd.get("longitude") || "").trim().replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
      if ((latRaw === "") !== (lngRaw === "")) throw new Error("موقعیت نقشه باید هر دو مقدار عرض و طول جغرافیایی را داشته باشد.");
      const payload = {
        title: fd.get("title"), location: fd.get("location"), centralOffice: fd.get("centralOffice") || "", notes: fd.get("notes"),
        latitude: latRaw === "" ? null : Number(latRaw), longitude: lngRaw === "" ? null : Number(lngRaw),
        managerId: fd.get("managerId") ? Number(fd.get("managerId")) : null,
        startDate: fd.get("startDate") || null, endDate: fd.get("endDate") || null,
        tagIds: checkedValues(form, "tagIds"), customerIds: checkedValues(form, "customerIds"), userIds: checkedValues(form, "userIds")
      };
      if (p) { await PUT(`/api/projects/${p.id}`, payload); closeModal(); toast("پروژه به‌روزرسانی شد."); renderPage(); }
      else {
        const res = await POST("/api/projects", payload);
        closeModal(); toast("پروژه جدید ایجاد شد.");
        state.projectView = res.id; state.projTab = "overview"; navigate("projects", { projectId: res.id });
      }
    }
  });
}

/* ------------------------------ All projects map ------------------------------ */
ACTIONS["projects-map"] = () => openProjectsMapModal();
async function openProjectsMapModal() {
  await loadMapTiles();
  let projects = [];
  try { projects = await GET("/api/projects?archived=all"); } catch (e) { return toast(e.message, "error"); }
  const located = projects.filter((p) => p.latitude !== null && p.latitude !== undefined && p.longitude !== null && p.longitude !== undefined);
  const html = `<div class="alert info">${faDigits(located.length)} پروژه از ${faDigits(projects.length)} پروژه دارای موقعیت روی نقشه هستند. برای دیدن مشخصات هر پروژه روی نشانگر آن کلیک کنید.</div>
    ${typeof L === "undefined" ? `<div class="alert bad">کتابخانه نقشه بارگذاری نشد.</div>` : `<div id="projectsMap" class="map-picker map-large"></div>`}
    ${located.length < projects.length ? `<div class="muted" style="margin-top:8px">پروژه‌های بدون موقعیت: ${projects.filter((p) => !located.includes(p)).slice(0, 30).map((p) => esc(p.title)).join("، ")}${projects.length - located.length > 30 ? " و ..." : ""}</div>` : ""}`;
  openModal({
    title: "نقشه موقعیت پروژه‌ها", wide: true, html,
    onMount(form) {
      const box = form.querySelector("#projectsMap");
      if (!box || typeof L === "undefined") return;
      setTimeout(() => {
        if (form.querySelector("#projectsMap") !== document.querySelector("#projectsMap")) return;
        const map = createLeafletMap(box, ISFAHAN_CENTER, 11);
        if (!map) return;
        map.invalidateSize();
        const bounds = [];
        map.on("popupopen", (e) => {
          const btn = e.popup.getElement().querySelector("[data-open-proj]");
          if (btn) btn.addEventListener("click", () => {
            const pid = Number(btn.dataset.openProj);
            closeModal(); state.projectView = pid; state.projTab = "overview"; navigate("projects", { projectId: pid });
          });
        });
        located.forEach((p) => {
          const lat = Number(p.latitude), lng = Number(p.longitude);
          bounds.push([lat, lng]);
          const marker = L.marker([lat, lng]).addTo(map);
          marker.bindPopup(`<div style="font-family:inherit;direction:rtl;min-width:200px;line-height:1.9">
            <b>${esc(p.title)}</b> ${p.code ? `<small>(${esc(p.code)})</small>` : ""}<br>
            ${p.central_office ? `مرکز مخابراتی: ${esc(p.central_office)}<br>` : ""}
            ${p.location ? `<small>${esc(p.location)}</small><br>` : ""}
            <button type="button" class="btn sm primary" data-open-proj="${p.id}" style="margin-top:6px">مشاهده پروژه</button></div>`);
        });
        if (bounds.length === 1) map.setView(bounds[0], 15);
        else if (bounds.length > 1) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 });
      }, 80);
    }
  });
}

/* --------------------------- Single project location --------------------------- */
ACTIONS["project-location"] = async (el) => {
  await loadMapTiles();
  const d = state.projectDetail;
  const id = Number(el.dataset.id);
  let project = d && Number(d.project.id) === id ? d.project : null;
  if (!project) { try { project = (await GET(`/api/projects/${id}`)).project; } catch (e) { return toast(e.message, "error"); } }
  if (project.latitude === null || project.latitude === undefined || project.longitude === null || project.longitude === undefined) {
    return toast("برای این پروژه موقعیتی روی نقشه ثبت نشده است.", "error");
  }
  const lat = Number(project.latitude), lng = Number(project.longitude);
  const html = `<div class="muted" style="margin-bottom:8px">${esc(project.title)}${project.central_office ? ` • مرکز مخابراتی: ${esc(project.central_office)}` : ""}</div>
    ${typeof L === "undefined" ? `<div class="alert bad">کتابخانه نقشه بارگذاری نشد.</div>` : `<div id="singleProjectMap" class="map-picker map-large"></div>`}
    <div class="map-tools" style="margin-top:8px">
      <span class="muted">مختصات: ${faDigits(lat.toFixed(6))} ، ${faDigits(lng.toFixed(6))}</span>
      <a class="btn sm ghost" href="https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}" target="_blank" rel="noopener">باز کردن در نقشه</a>
    </div>
    <div class="muted" id="singleMapAddress" style="margin-top:6px">${project.location ? "آدرس ثبت‌شده: " + esc(project.location) : ""}</div>`;
  openModal({
    title: "موقعیت پروژه روی نقشه", wide: true, html,
    onMount(form) {
      const box = form.querySelector("#singleProjectMap");
      if (!box || typeof L === "undefined") return;
      setTimeout(() => {
        if (form.querySelector("#singleProjectMap") !== document.querySelector("#singleProjectMap")) return;
        const map = createLeafletMap(box, [lat, lng], 15);
        if (!map) return;
        map.invalidateSize();
        L.marker([lat, lng]).addTo(map).bindPopup(`<b style="font-family:inherit">${esc(project.title)}</b>`);
        if (!project.location) {
          reverseGeocode(lat, lng).then((addr) => {
            const t = form.querySelector("#singleMapAddress");
            if (t && addr) t.textContent = "آدرس تقریبی: " + addr;
          });
        }
      }, 80);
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
    case "created": return `ایجاد پروژه با مسئولیت ${d.manager_id ? "کاربر #" + faDigits(d.manager_id) : "—"}${d.central_office ? ` • مرکز مخابراتی: ${d.central_office}` : ""}`;
    case "updated": {
      const parts = [];
      if (d.central_office_changed) parts.push(`مرکز مخابراتی: ${d.central_office_changed.from || "—"} ← ${d.central_office_changed.to || "—"}`);
      if (d.location_changed) parts.push(`موقعیت/آدرس: ${d.location_changed.from || "—"} ← ${d.location_changed.to || "—"}`);
      if (d.location_on_map_changed) parts.push("موقعیت روی نقشه تغییر کرد");
      return parts.length ? parts.join(" • ") : `ویرایش اطلاعات پروژه${d.title ? ` (${d.title})` : ""}`;
    }
    case "status_changed": return `${LABELS.projectStatus[d.from] || d.from || "—"} ← ${LABELS.projectStatus[d.to] || d.to || "—"}`;
    case "customer_added": return d.name ? `افزودن مشتری: ${d.name}` : `افزودن مشتری #${faDigits(d.customer_id || "")}`;
    case "customer_removed": return `حذف مشتری #${faDigits(d.customer_id || "")}`;
    case "user_added": return d.name ? `افزودن عضو تیم: ${d.name}` : `افزودن عضو تیم #${faDigits(d.user_id || "")}`;
    case "user_removed": return `حذف عضو تیم #${faDigits(d.user_id || "")}`;
    case "invoice_issued": return `فاکتور ${d.number || ""} به مبلغ ${money(d.total)}`;
    case "invoice_cancelled": return `ابطال فاکتور ${d.number || ""} به مبلغ ${money(d.total)}`;
    case "proforma_converted": return `تبدیل پیش‌فاکتور به فاکتور ${d.number || ""} به مبلغ ${money(d.total)}`;
    case "payment_recorded": return `${d.direction === "in" ? "دریافت" : "پرداخت"} ${d.direction === "out" ? "−" + money(d.amount) : money(d.amount)} (${LABELS.method[d.method] || d.method || ""})`;
    case "payment_voided": return "ابطال سند مالی";
    case "cheque_status_changed": return `وضعیت چک: ${LABELS.chequeStatus[d.cheque_status] || d.cheque_status || ""}`;
    case "task_created": return `وظیفه «${d.title || ""}» ارجاع شد${d.assignee_name ? " به " + d.assignee_name : ""}`;
    case "task_status_changed": return `وظیفه «${d.title || ""}»: ${LABELS.taskStatus[d.from] || d.from || "—"} ← ${LABELS.taskStatus[d.to] || d.to || "—"}`;
    case "message": return `پیام: ${d.excerpt || ""}`;
    case "attachment_added": return `پیوست: ${d.file_name || ""}`;
    case "attachment_removed": return `حذف پیوست: ${d.file_name || ""}`;
    case "stock_in": return `ورود ${faDigits(d.quantity)} عدد ${d.name || "کالا"} به انبار${d.purchase_number ? ` (فاکتور خرید ${d.purchase_number})` : ""}`;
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

  const hasMap = p.latitude !== null && p.latitude !== undefined && p.longitude !== null && p.longitude !== undefined;
  let html = `<div class="hero"><div><button class="btn sm ghost" data-action="proj-back" style="margin-bottom:8px">→ بازگشت به لیست پروژه‌ها</button>
      <h3>${esc(p.title)} ${pill(p.code || "")} ${projectStatusPill(p)}</h3>
      <div class="muted">${p.central_office ? `مرکز مخابراتی: ${esc(p.central_office)} • ` : ""}${esc(p.location || "بدون موقعیت")} • مسئول: ${esc(p.manager_name || "—")} • شروع: ${faDate(p.start_date)}${p.end_date ? ` • پایان: ${faDate(p.end_date)}` : ""}</div></div>
    <div class="head-actions">
      ${hasMap ? `<button class="btn ghost" data-action="project-location" data-id="${p.id}">موقعیت روی نقشه</button>` : ""}
      ${canManage ? `<button class="btn ghost" data-action="edit-project" data-id="${p.id}">ویرایش پروژه</button>` : ""}
      ${canManage && !p.archived_at ? `<button class="btn warn" data-action="toggle-project-status" data-id="${p.id}" data-status="completed">تکمیل و بایگانی</button>` : ""}
      ${canManage && p.archived_at ? `<button class="btn primary" data-action="toggle-project-status" data-id="${p.id}" data-status="in_progress">خروج از بایگانی و فعال‌سازی</button>` : ""}
    </div></div>
    ${p.archived_at ? `<div class="alert warn">این پروژه در تاریخ ${faDateTime(p.archived_at)} بایگانی شده است.</div>` : ""}
    <div class="mini-stats">
      <div class="mini-stat"><small>فروش پروژه (فاکتور صادرشده)</small><b>${money(s.invoice_total)}</b></div>
      <div class="mini-stat"><small>دریافتی پروژه</small><b class="balance-positive">${money(s.received_total)}</b></div>
      <div class="mini-stat"><small>پرداختی پروژه (خارج)</small><b>−${money(s.out_payments)}</b></div>
      <div class="mini-stat"><small>هزینهٔ پیمانکار/تأمین‌کننده (فاکتور تأییدشده)</small><b>−${money(s.contractor_cost || 0)}</b></div>
      <div class="mini-stat"><small>سود پروژه (پس از بهای کالا و پیمانکار)</small><b class="${s.profit >= 0 ? "balance-positive" : "balance-negative"}">${signedMoney(s.profit)}</b><small>بهای کالای فروش‌رفته: ${money(s.cogs)} • هزینهٔ پیمانکار: ${money(s.contractor_cost || 0)}</small></div>
    </div>
    ${tabsHtml([["overview", "اطلاعات کلی"], ["customers", `مشتریان (${faDigits(d.customers.length)})`], ["team", `تیم (${faDigits(d.team.length)})`], ["tasks", `وظایف (${faDigits(d.tasks.length)})`], ["finance", "اسناد مالی"], ["history", "تاریخچه"], ["chat", `گفتگو و پیوست‌ها (${faDigits(d.messages.length)})`]]
      .map(([k, l]) => ({ label: l, active: tab === k, attrs: `data-action="proj-tab" data-tab="${k}"` })))}
`;

  if (tab === "overview") {
    html += `<div class="panel"><div class="panel-head"><h4>اطلاعات پروژه</h4></div>
      <div class="kv">
        <div><b>کد پروژه</b>${esc(p.code || "—")}</div>
        <div><b>مسئول پروژه</b>${esc(p.manager_name || "—")}</div>
        <div><b>ایجادکننده</b>${esc(p.creator_name || "—")}</div>
        <div><b>تاریخ ایجاد</b>${faDateTime(p.created_at)}</div>
        <div><b>تاریخ شروع</b>${faDate(p.start_date)}</div>
        <div><b>تاریخ پایان</b>${p.end_date ? faDate(p.end_date) : "—"}</div>
        <div><b>مرکز مخابراتی</b>${esc(p.central_office || "—")}</div>
        <div><b>موقعیت / آدرس</b>${esc(p.location || "—")}</div>
        <div><b>موقعیت روی نقشه</b>${hasMap ? `<span>${faDigits(Number(p.latitude).toFixed(6))} ، ${faDigits(Number(p.longitude).toFixed(6))}</span> <button class="btn sm ghost" data-action="project-location" data-id="${p.id}">مشاهده روی نقشه</button>` : "—"}</div>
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
    html += `<div class="panel"><div class="panel-head"><h4>مشتریان پروژه و مانده حساب</h4><span>مانده منفی و قرمز = ما به این مشتری بدهکاریم (مثلاً پیش‌پرداخت بیشتر از فروش)</span></div>
      ${canAny(["finance.view", "finance.manage"]) ? `<div class="toolbar"><button class="btn sm ghost" data-action="export-excel" data-type="invoices" data-project-id="${p.id}">خروجی اکسل فاکتورهای پروژه</button><button class="btn sm ghost" data-action="export-excel" data-type="payments" data-project-id="${p.id}">خروجی اکسل اسناد مالی پروژه</button></div>` : ""}
      <div class="table-wrap"><table class="data-table"><thead><tr><th>مشتری</th><th>تلفن</th><th>فروش این پروژه</th><th>دریافتی این پروژه</th><th>مانده این پروژه</th><th>مانده کل مشتری</th>${canManage ? "<th>عملیات</th>" : ""}</tr></thead><tbody>` +
      (d.customers.length ? d.customers.map((c) => `<tr><td class="wrap"><b>${esc(c.full_name)}</b></td><td>${esc(c.phone || "—")}</td><td>${money(c.project_invoiced)}</td><td class="balance-positive">${money(c.project_received)}</td><td>${balanceHtml(c.project_balance)}</td><td>${balanceHtml(c.total_balance)}</td>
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
        <div class="table-wrap"><table class="data-table"><thead><tr><th>تاریخ</th><th>نوع</th><th>طرف حساب</th><th>روش</th><th>دسته‌بندی</th><th>مبلغ</th><th>توضیحات</th></tr></thead><tbody>` +
        (payments.length ? payments.map((x) => `<tr><td>${faDate(x.payment_date)}</td><td>${x.direction === "in" ? pill("دریافت", "good") : pill("پرداخت", "bad")}</td><td>${esc(x.customer_name || x.person_name || "—")}</td><td>${esc(LABELS.method[x.method] || x.method)}${x.method === "cheque" ? ` ${pill(LABELS.chequeStatus[x.cheque_status] || "", LABELS.chequeClass[x.cheque_status])}` : ""}</td><td>${esc(x.category_title || "—")}</td><td><b>${x.direction === "out" ? "−" + money(x.amount) : money(x.amount)}</b></td><td class="wrap">${esc(x.description || "—")}${x.voided_at ? ` ${pill("ابطال‌شده", "bad")}` : ""}</td></tr>`).join("") : emptyRow(7)) +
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
    <div class="panel"><div class="panel-head"><h4>پیوست‌ها و تصاویر</h4><span>حداکثر ۸ مگابایت برای هر فایل (تصویر، PDF، Word، Excel، فشرده و ...)</span></div>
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
    if (file.size > 8 * 1024 * 1024) return toast("حجم فایل نباید بیشتر از ۸ مگابایت باشد.", "error");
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
