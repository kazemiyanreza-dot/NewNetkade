# دستیار هوشمند مدیر سیستم — نقشهٔ اجرا

سند طراحی: `docs/superpowers/specs/2026-12-30-ai-assistant-design.md`

هدف: پیاده‌سازی دستیار چت فارسی داخل پنل (GapGPT سازگار با OpenAI) با دو مجوز `assistant.use` (گزارش/راهنمایی)
و `assistant.manage` (اعمال تغییرات)، راهنمای کل سیستم، ابزارهای خواندنی برای اپراتورها (مشتری + تاریخچهٔ سفارش)
و ابزارهای نوشتنی با تأیید مدیر برای تغییرات مالی/گروهی.

## قواعد کلی

- بدون وابستگی npm جدید؛ از `fetch` سراسری Node و `express-rate-limit` موجود استفاده می‌شود.
- کلید `GAPGPT_API_KEY` فقط سمت سرور. مدل: `GAPGPT_MODEL` (پیش‌فرض `gpt-4o-mini`)، آدرس: `GAPGPT_BASE_URL`
  (پیش‌فرض `https://api.gapgpt.app/v1`).
- همهٔ پاسخ‌های خطا فارسی و خوانا؛ `HttpError` با status مناسب.
- هیچ SQLی از مدل پذیرفته نمی‌شود؛ فقط ابزارهای ثبت‌شده.
- هر ابزار خواندنی دقیقاً همان محدودهٔ دسترسی UI را اعمال می‌کند.

## فایل‌ها

| فایل | نقش |
|---|---|
| `database/migrations/007_ai_assistant.sql` | جدول `assistant_proposals` + دو مجوز |
| `src/assistant/system-guide.md` | راهنمای کل سیستم (تزریق در پرامپت) |
| `src/assistant/llm.js` | تنظیمات GapGPT، فراخوانی chat/completions، حلقهٔ tool-calling |
| `src/assistant/tools.js` | رجیستری ابزارها (read/low/confirm) + اجرا/آماده‌سازی پیشنهاد |
| `src/assistant/service.js` | chat، ساخت/اعمال/لغو پیشنهاد، audit، تضمین snapshot |
| `src/routes/assistant.js` | مسیرهای `/api/assistant/*` |
| `src/dashboard.js` | استخراج `computeDashboard(user)` از `src/routes/reports.js` |
| `server.js` | mount کردن مسیر دستیار |
| `public/index.html` | آیتم ناوبری + اسکریپت `assistant.js` |
| `public/app.js` | `PAGE_TITLES.assistant` و `LABELS.section.assistant` |
| `public/js/assistant.js` | صفحهٔ چت، کارت پیشنهاد، حالت‌ها |
| `public/styles.css` | استایل چت/پیشنهاد هماهنگ با تم |

## ابزارها

### خواندنی (`risk: "read"`)

| نام | ورودی | دسترسی | خروجی |
|---|---|---|---|
| `search_orders` | `{ q?, status?, typeId?, from?, to?, limit? }` | `ORDER_PERMS` + `typeScope` | حداکثر ۲۰ سفارش؛ پورسانت فقط مدیر/مالی یا سفارش خود کاربر |
| `get_order` | `{ orderId }` | مثل `canAccessOrder` | جزئیات + ۱۰ رویداد آخر تاریخچه + ۵ پیگیری آخر |
| `search_customers` | `{ q?, source? }` | دستی: `customerScope`؛ سایت: فقط `orders.finance`/`orders.admin` | حداکثر ۲۰ مشتری |
| `get_customer_history` | `{ customerId?, phone? }` | سایت: مالی/مدیر؛ دستی: `canAccessCustomer` | هویت + سفارش‌ها (اپراتور: فقط نوع‌های مجاز و بدون دادهٔ مالی) |
| `get_orders_summary` | `{}` | `ORDER_PERMS` | شمارش‌های صف/من/پیش‌نویس/مشکل/مالی + انواع قابل مشاهده |
| `get_dashboard_summary` | `{}` | هر کاربر مجاز دستیار | خروجی `computeDashboard(user)` |
| `list_order_types` | `{}` | هر کاربر مجاز دستیار؛ پورسانت فقط `orders.admin` | انواع سفارش |
| `get_order_settings` | `{}` | `orders.admin` | `getOrdersSettings` |

### نوشتنی

| نام | ریسک | ورودی | دسترسی | رفتار |
|---|---|---|---|---|
| `update_order_type_info` | `low` | `{ orderTypeId, title?, description?, slaHours?, sortOrder? }` | `assistant.manage` + `orders.admin` | اعمال فوری در تراکنش + audit `assistant_update_order_type_info` |
| `set_order_type_commission` | `confirm` | `{ orderTypeId, commissionPercent }` (۰..۱۰۰) | `assistant.manage` + `orders.admin` | پیشنهاد → تأیید → اعمال |
| `adjust_all_commissions` | `confirm` | `{ delta }` (−۱۰۰..+۱۰۰) | `assistant.manage` + `orders.admin` | همهٔ `order_types.commission_percent` و `order_type_users.commission_percent` غیرnull؛ سرریز ۰..۱۰۰ → بدون پیشنهاد، خطای روشن |

## جریان پیشنهاد (confirm)

1. مدل ابزار confirm را صدا می‌زند → `prepare` ردیف‌های هدف و قدیم/جدید را می‌سازد (بدون نوشتن).
2. `service` در `assistant_proposals` درج می‌کند: `preview_json = { rows, snapshot }`، `expires_at = NOW() + 15 MIN`،
   `summary`، `status='pending'`.
3. پاسخ ابزار به مدل: `{ status: "pending_confirmation", proposalId, title, summary, rows }`.
4. پاسخ `chat`: `{ reply, proposals: [{ id, tool, title, summary, rows, status }] }`.
5. `apply` (تراکنش): قفل ردیف پیشنهاد → بررسی مالک/وضعیت/انقضا/مجوز → قفل ردیف‌های هدف و مقایسه با
   `snapshot[].oldValue` → اگر هر ردیف تغییر کرده باشد `409` → اعمال `newValue`ها → audit → `status='applied'`.
6. `cancel`: فقط `pending` و مالک → `status='cancelled'`.

`snapshot[]` = `{ table: "order_types"|"order_type_users", id, field, oldValue, newValue }`.
`rows[]` = `{ label, from, to }` برای نمایش.

## گام‌ها (TDD)

1. **مهاجرت ۰۰۷**: جدول + دو مجوز. (با اجرای سرور تست روی `netkade_test` اعمال می‌شود.)
2. **راهنما**: `system-guide.md` کامل فارسی برای همهٔ ماژول‌ها.
3. **`llm.js`**: `gapgptConfig()`, `runAssistantLoop({ user, messages, tools, onToolCall })`؛ حداکثر ۶ دور، timeout ۶۰ ثانیه.
4. **`dashboard.js`**: استخراج از `reports.js` و استفاده در مسیر `/api/dashboard` و ابزار `get_dashboard_summary`.
5. **`tools.js`**: ابزارها + `getToolDefinitions(user)` + `executeTool(name, ctx)` + `prepareProposal`.
6. **`service.js`** + **`routes/assistant.js`** + mount در `server.js`.
7. **تست e2e** (`e2e-assistant.cjs` در پوشهٔ temp) با سرور ساختگی GapGPT روی `127.0.0.1:3199`:
   - status برای مدیر (`configured=true`, `canManage=true`)
   - chat «افزایش نیم درصد» → یک پیشنهاد، بدون تغییر نرخ‌ها قبل از تأیید → apply → نرخ‌ها +۰٫۵ → audit
   - apply دوباره → ۴۰۰؛ cancel → ۲۰۰ و apply بعدش → ۴۰۰
   - تغییر دستی نرخ بین پیشنهاد و تأیید → apply → ۴۰۹
   - سرریز (`delta=100` روی نرخ ۹۹٫۸) → بدون پیشنهاد + پیام خطا
   - `update_order_type_info` → اعمال خودکار + audit
   - کاربر فقط `assistant.use`: ابزار نوشتنی در فهرست ارسالی نیست، apply → ۴۰۳، جست‌وجوی سفارش بدون پورسانت
   - `get_customer_history` برای مشتری سایت با کاربر بدون مجوز مالی → خطای ۴۰۳/پیام عدم دسترسی
8. **فرانت‌اند**: ناوبری، صفحهٔ چت، کارت پیشنهاد، حالت فقط‌خواندنی/مدیریت، نمایش `configured=false`.
9. **بازبینی چشمی** با مرورگر در پنل باریک و ۱۲۸۰px؛ بدون خطای کنسول.
10. **کامیت/پوش، ساخت zip، استقرار در PaaS، تنظیم `GAPGPT_API_KEY` و `GAPGPT_MODEL`، تأیید زنده.**

## معیار پذیرش

- همهٔ تست‌های e2e قبلی (orders/admin/unpaid/pro) + تست جدید دستیار سبز.
- `GET /api/assistant/status` بدون کلید → `configured=false`؛ با کلید → `true`.
- هیچ کلید API در پاسخ‌ها یا فایل‌های فرانت‌اند نیست.
- کاربر بدون `assistant.manage` هیچ ابزار نوشتنی نمی‌بیند و نمی‌تواند apply/cancel کند.
