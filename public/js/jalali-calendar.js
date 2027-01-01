/**
 * Jalali (Shamsi) calendar picker for every [data-jdate] input.
 * Adds a calendar icon next to each date field and opens a floating, Shamsi-only
 * month grid. Selecting a day writes "YYYY/MM/DD" into the input and fires an
 * `input` event so the existing form logic keeps working. Typing still works.
 *
 * Depends on globals from jalali-math.js (JalaliMath) and app.js (J_MONTHS, faDigits, jDate, jDate syntax).
 */
(function () {
  const WEEKDAYS = ["ش", "ی", "د", "س", "چ", "پ", "ج"]; // 0=شنبه .. 6=جمعه
  const MONTHS = (typeof J_MONTHS !== "undefined" && Array.isArray(J_MONTHS))
    ? J_MONTHS
    : ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];

  const pad = (n) => String(n).padStart(2, "0");
  const fa = (v) => (typeof faDigits === "function" ? faDigits(v) : String(v));

  let pop = null;       // the single floating popup element
  let popFor = null;    // the input it currently belongs to
  let view = null;      // { jy, jm }

  function todayJ() {
    const t = new Date();
    return JalaliMath.d2j(JalaliMath.jG2d(t.getFullYear(), t.getMonth() + 1, t.getDate()));
  }

  function currentJalali(inp) {
    const raw = String(inp.value || "").trim();
    const m = /^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/.exec(raw);
    if (m) {
      const jy = Number(m[1]), jm = Number(m[2]), jd = Number(m[3]);
      if (jy >= 1200 && jy <= 1600 && jm >= 1 && jm <= 12 && jd >= 1 && jd <= 31) return { jy, jm, jd };
    }
    return todayJ();
  }

  function close() {
    if (pop) { pop.remove(); pop = null; popFor = null; view = null; }
  }

  function render() {
    const g = JalaliMath.grid(view.jy, view.jm);
    const t = todayJ();
    const lead = Number.isFinite(g.startWeekday) ? g.startWeekday : 0;
    let cells = "";
    for (let i = 0; i < lead; i++) cells += `<span class="jc-empty"></span>`;
    for (let d = 1; d <= g.days; d++) {
      const isToday = view.jy === t.jy && view.jm === t.jm && d === t.jd;
      cells += `<button type="button" class="jc-day${isToday ? " is-today" : ""}" data-day="${d}">${fa(d)}</button>`;
    }
    pop.innerHTML = `
      <div class="jc-head">
        <button type="button" class="jc-nav" data-nav="-1" aria-label="ماه قبل">‹</button>
        <span class="jc-title">${MONTHS[view.jm - 1]} ${fa(view.jy)}</span>
        <button type="button" class="jc-nav" data-nav="1" aria-label="ماه بعد">›</button>
      </div>
      <div class="jc-grid jc-week">${WEEKDAYS.map((w) => `<span class="jc-wd">${w}</span>`).join("")}</div>
      <div class="jc-grid">${cells}</div>
      <div class="jc-foot"><button type="button" class="jc-today">امروز</button></div>`;
  }

  function place(inp) {
    const r = inp.getBoundingClientRect();
    const width = 268;
    let left = r.left;
    if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
    const below = r.bottom + 6;
    const height = pop.offsetHeight || 300;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, r.top - height - 6) : below;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function open(inp) {
    close();
    popFor = inp;
    view = currentJalali(inp);
    pop = document.createElement("div");
    pop.className = "jdate-pop";
    pop.addEventListener("mousedown", (e) => e.preventDefault());
    pop.addEventListener("click", (e) => {
      const nav = e.target.closest("[data-nav]");
      if (nav) {
        let jm = view.jm + Number(nav.dataset.nav);
        let jy = view.jy;
        if (jm < 1) { jm = 12; jy -= 1; }
        if (jm > 12) { jm = 1; jy += 1; }
        if (jy < 1200 || jy > 1600) return; // keep within the supported Jalali range
        view = { jy, jm };
        render(); place(inp);
        return;
      }
      if (e.target.closest(".jc-today")) {
        const t = todayJ();
        view = { jy: t.jy, jm: t.jm };
        render(); place(inp);
        pick(t.jd);
        return;
      }
      const day = e.target.closest("[data-day]");
      if (day) pick(Number(day.dataset.day));
    });
    document.body.appendChild(pop);
    render();
    place(inp);
  }

  function pick(day) {
    if (!popFor) return;
    popFor.value = `${view.jy}/${pad(view.jm)}/${pad(day)}`;
    popFor.dispatchEvent(new Event("input", { bubbles: true }));
    close();
  }

  function enhance(root) {
    const scope = root && root.querySelectorAll ? root : document;
    const inputs = [];
    if (scope.matches && scope.matches("[data-jdate]")) inputs.push(scope);
    scope.querySelectorAll("[data-jdate]").forEach((el) => inputs.push(el));
    for (const inp of inputs) {
      if (inp.dataset.jcalReady) continue;
      inp.dataset.jcalReady = "1";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "jdate-cal";
      btn.setAttribute("aria-label", "انتخاب تاریخ");
      btn.tabIndex = -1;
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        if (popFor === inp) close(); else open(inp);
      });
      inp.insertAdjacentElement("afterend", btn);
    }
  }

  document.addEventListener("mousedown", (e) => {
    if (!pop) return;
    if (pop.contains(e.target) || (popFor && popFor === e.target) || e.target.closest && e.target.closest(".jdate-cal")) return;
    close();
  });
  window.addEventListener("resize", () => { if (pop && popFor) close(); });
  window.addEventListener("scroll", () => { if (pop) close(); }, true);

  function attach() {
    enhance(document.body);
    const obs = new MutationObserver((muts) => {
      for (const m of muts) {
        m.addedNodes.forEach((n) => { if (n.nodeType === 1) enhance(n); });
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }

  window.JalaliCalendar = { attach, open, close, grid: (jy, jm) => JalaliMath.grid(jy, jm) };
})();
