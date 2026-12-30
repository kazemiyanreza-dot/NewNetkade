/* AI assistant page (GapGPT-backed, server tools only) */
"use strict";

const assistantState = {
  userId: null,
  messages: [], // { role: "user"|"assistant", content }
  proposals: [], // { id, tool, title, summary, rows, status, note }
  status: null,
  loading: false,
  error: ""
};

const ASSISTANT_SUGGESTIONS = [
  "همهٔ پورسانت‌ها را نیم درصد افزایش بده",
  "خلاصهٔ وضعیت سفارش‌های سایت را بگو",
  "مشتری با شمارهٔ 09120000000 را پیدا کن و سفارش‌هایش را بگو",
  "راهنمای ثبت سفارش سایت و پورسانت را توضیح بده"
];

const ASSISTANT_SUGGESTIONS_MANAGE = [
  "همهٔ پورسانت‌ها را نیم درصد افزایش بده",
  "نرخ پورسانت نوع سفارش «سایر» را ۵ درصد کن",
  "عنوان نوع سفارش ۲ را به «خدمات ویژه» تغییر بده",
  "خلاصهٔ وضعیت سفارش‌های سایت را بگو"
];

function assistantNl2br(text) {
  let html = esc(String(text || ""));
  // light markdown rendering (escape first, then safe patterns only)
  html = html.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  const out = [];
  for (const raw of html.split("\n")) {
    const t = raw.replace(/\s+$/, "");
    if (/^#{1,5}\s*\S/.test(t)) out.push(`<div class="chat-h">${t.replace(/^#{1,5}\s*/, "")}</div>`);
    else if (/^\s*[-•]\s+\S/.test(t)) out.push(`<div class="chat-li">${t.replace(/^\s*[-•]\s+/, "")}</div>`);
    else out.push(t);
  }
  return out.join("<br>");
}

function assistantScroll() {
  const box = $("#assistantMessages");
  if (box) box.scrollTop = box.scrollHeight;
}

function assistantProposalStatus(status) {
  if (status === "applied") return { label: "اعمال شد", cls: "good" };
  if (status === "cancelled") return { label: "لغو شد", cls: "" };
  if (status === "stale") return { label: "نیاز به پیش‌نمایش تازه", cls: "warn" };
  return { label: "در انتظار تأیید", cls: "warn" };
}

function assistantProposalHtml(p, manage) {
  const st = assistantProposalStatus(p.status);
  const rows = Array.isArray(p.rows) ? p.rows : [];
  const rowsHtml = rows.length
    ? `<div class="table-wrap"><table class="data-table compact proposal-table"><thead><tr><th>مورد</th><th>فعلی</th><th>جدید</th></tr></thead><tbody>${rows.map((r) =>
      `<tr><td class="wrap">${esc(r.label)}</td><td>${faDigits(r.from)}٪</td><td><b>${faDigits(r.to)}٪</b></td></tr>`).join("")}</tbody></table></div>`
    : "";
  const actions = p.status === "pending" && manage
    ? `<div class="proposal-actions"><button class="btn primary sm" data-action="assistant-apply" data-id="${p.id}">تأیید و اعمال</button><button class="btn ghost sm" data-action="assistant-cancel" data-id="${p.id}">لغو</button></div>`
    : "";
  return `<div class="proposal-card ${esc(p.status)}" data-proposal="${p.id}">
    <div class="proposal-head"><b>${esc(p.title || "پیشنهاد تغییر")}</b>${pill(st.label, st.cls)}</div>
    ${p.summary ? `<p class="proposal-summary">${esc(p.summary)}</p>` : ""}
    ${rowsHtml}
    ${p.note ? `<div class="proposal-note">${esc(p.note)}</div>` : ""}
    ${actions}
  </div>`;
}

function assistantMessagesHtml(manage) {
  let html = "";
  if (!assistantState.messages.length) {
    const list = manage ? ASSISTANT_SUGGESTIONS_MANAGE : ASSISTANT_SUGGESTIONS;
    html += `<div class="assistant-welcome">
      <div class="assistant-welcome-mark">✦</div>
      <h4>سلام! چطور می‌توانم کمک کنم؟</h4>
      <p>دربارهٔ سفارش‌های سایت، مشتریان، پورسانت‌ها و سایر بخش‌های سیستم بپرسید یا تغییر بخواهید. یکی از نمونه‌ها را امتحان کنید:</p>
      <div class="assistant-chips">${list.map((s) => `<button type="button" class="assistant-chip" data-action="assistant-suggest" data-text="${esc(s)}">${esc(s)}</button>`).join("")}</div>
    </div>`;
  }
  for (const m of assistantState.messages) {
    if (m.role === "user") {
      html += `<div class="chat-row user"><div class="chat-bubble user">${assistantNl2br(m.content)}</div></div>`;
    } else {
      html += `<div class="chat-row assistant"><div class="chat-avatar" aria-hidden="true">✦</div><div class="chat-bubble assistant">${assistantNl2br(m.content)}</div></div>`;
    }
  }
  if (assistantState.error) html += `<div class="chat-row assistant"><div class="chat-avatar" aria-hidden="true">!</div><div class="chat-bubble assistant error">${esc(assistantState.error)}</div></div>`;
  if (assistantState.loading) html += `<div class="chat-row assistant"><div class="chat-avatar" aria-hidden="true">✦</div><div class="chat-bubble assistant thinking"><span></span><span></span><span></span></div></div>`;
  const visibleProposals = assistantState.proposals.filter((p) => p.status !== "cancelled");
  if (visibleProposals.length) {
    html += `<div class="assistant-proposals">${visibleProposals.map((p) => assistantProposalHtml(p, manage)).join("")}</div>`;
  }
  return html;
}

PAGES.assistant = async () => {
  let st;
  try { st = await GET("/api/assistant/status"); } catch (_) { st = { configured: false, canManage: false, canUse: false }; }
  if (assistantState.userId !== (state.user && state.user.id)) {
    assistantState.userId = state.user ? state.user.id : null;
    assistantState.messages = []; assistantState.proposals = []; assistantState.error = "";
  }
  assistantState.status = st;
  const manage = Boolean(st.canManage);
  const modePill = manage ? pill("گزارش و اعمال تغییرات", "warn") : pill("فقط گزارش و راهنمایی", "info");
  let html = `<div class="page-heading assistant-heading">
    <div><h3>دستیار هوشمند نتکده</h3><p>تغییرات را با جملهٔ فارسی بخواهید، مشترک و سفارش‌ها را سریع پیدا کنید یا دربارهٔ بخش‌های سیستم بپرسید.</p></div>
    <div class="head-actions assistant-mode-box"><span class="muted">حالت دسترسی شما:</span> ${modePill}${assistantState.messages.length ? `<button class="btn sm ghost" data-action="assistant-clear">گفتگوی جدید</button>` : ""}</div>
  </div>`;
  if (!st.configured) {
    html += `<div class="alert warn">کلید API دستیار هوشمند روی سرور تنظیم نشده است. مدیر سیستم باید متغیر محیطی <code>GAPGPT_API_KEY</code> (و در صورت نیاز <code>GAPGPT_MODEL</code>) را در تنظیمات اپلیکیشن قرار دهد.</div>`;
  } else if (!st.canUse) {
    html += `<div class="alert warn">شما مجوز استفاده از دستیار هوشمند را ندارید.</div>`;
  }
  const disabled = !st.configured || !st.canUse || assistantState.loading;
  html += `<div class="assistant-shell">
    <div class="assistant-messages" id="assistantMessages" aria-live="polite">${assistantMessagesHtml(manage)}</div>
    <div class="assistant-composer">
      <textarea id="assistantInput" rows="2" maxlength="4000" placeholder="مثلاً: همهٔ پورسانت‌ها را نیم درصد افزایش بده" ${disabled ? "disabled" : ""}></textarea>
      <button class="btn primary" data-action="assistant-send" ${disabled ? "disabled" : ""}>${assistantState.loading ? "در حال فکر…" : "ارسال"}</button>
    </div>
    <div class="assistant-hint">Enter ارسال • Shift+Enter خط جدید • ${manage ? "تغییرات مالی یا گروهی فقط پس از تأیید شما اعمال می‌شوند." : "در حالت گزارش و راهنمایی، دستیار فقط اطلاعات می‌دهد و تغییری اعمال نمی‌کند."}</div>
  </div>`;
  setTimeout(assistantScroll, 30);
  return html;
};

async function assistantSend() {
  if (assistantState.loading) return;
  const input = $("#assistantInput");
  const text = String((input && input.value) || "").trim();
  if (!text) return;
  const st = assistantState.status || {};
  if (!st.configured || !st.canUse) return;
  assistantState.messages.push({ role: "user", content: text });
  assistantState.error = "";
  assistantState.loading = true;
  await renderPage();
  try {
    const payload = {
      messages: assistantState.messages.slice(-20).map((m) => ({ role: m.role, content: m.content }))
    };
    const data = await POST("/api/assistant/chat", payload);
    assistantState.messages.push({ role: "assistant", content: data.reply || "پاسخی دریافت نشد." });
    for (const p of (data.proposals || [])) {
      if (!assistantState.proposals.some((x) => Number(x.id) === Number(p.id))) assistantState.proposals.push(p);
    }
  } catch (err) {
    assistantState.error = (err && err.message) || "خطا در ارتباط با دستیار.";
  } finally {
    assistantState.loading = false;
    await renderPage();
  }
}

ACTIONS["assistant-send"] = () => assistantSend();

ACTIONS["assistant-suggest"] = async (el) => {
  const input = $("#assistantInput");
  if (!input) return;
  input.value = el.dataset.text || "";
  await assistantSend();
};

ACTIONS["assistant-clear"] = async () => {
  if (assistantState.loading) return;
  assistantState.messages = [];
  assistantState.proposals = [];
  assistantState.error = "";
  await renderPage();
};

ACTIONS["assistant-apply"] = async (el) => {
  const id = Number(el.dataset.id);
  const p = assistantState.proposals.find((x) => Number(x.id) === id);
  if (!p) return;
  if (!confirm(`«${p.title || "این تغییر"}» اعمال شود؟`)) return;
  el.disabled = true;
  try {
    await POST(`/api/assistant/proposals/${id}/apply`);
    p.status = "applied"; p.note = "";
    assistantState.messages.push({ role: "assistant", content: `✅ «${p.title || "پیشنهاد"}» با موفقیت اعمال شد.` });
    toast("تغییر با موفقیت اعمال شد.");
  } catch (err) {
    if (err && err.status === 409) {
      p.status = "stale";
      p.note = err.message || "داده‌ها تغییر کرده‌اند؛ لطفاً پیشنهاد تازه بگیرید.";
    } else {
      p.note = (err && err.message) || "اعمال پیشنهاد ناموفق بود.";
    }
    toast(p.note, "error");
  }
  await renderPage();
};

ACTIONS["assistant-cancel"] = async (el) => {
  const id = Number(el.dataset.id);
  const p = assistantState.proposals.find((x) => Number(x.id) === id);
  if (!p) return;
  el.disabled = true;
  try {
    await POST(`/api/assistant/proposals/${id}/cancel`);
    p.status = "cancelled"; p.note = "";
    toast("پیشنهاد لغو شد.");
  } catch (err) {
    p.note = (err && err.message) || "لغو پیشنهاد ناموفق بود.";
    toast(p.note, "error");
  }
  await renderPage();
};

document.addEventListener("keydown", (e) => {
  const t = e.target;
  if (!t || t.id !== "assistantInput") return;
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!assistantState.loading) assistantSend().catch((err) => toast((err && err.message) || "خطا", "error"));
  }
});
