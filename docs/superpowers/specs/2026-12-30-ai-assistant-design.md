# دستیار هوشمند مدیر سیستم — سند طراحی

تاریخ: ۲۰۲۶-۱۲-۳۰

## ۱. هدف و چرایی

مدیر سیستم می‌خواهد به‌جای گشتن در صفحه‌های مختلف، تغییرات را با یک جملهٔ فارسی به یک دستیار داخل پنل بگوید
(مثلاً «همهٔ پورسانت‌ها را نیم درصد افزایش بده») و دستیار آن تغییر را در سیستم اعمال کند.
دستیار از API گپ‌جی‌پی‌تی (سازگار با OpenAI) استفاده می‌کند.

## ۲. اهداف

- یک صفحهٔ «دستیار» در پنل، فقط برای نقش مدیر سیستم (و هر کاربری که مجوز `assistant.use` بگیرد).
- چت فارسی؛ دستیار فقط از طریق «ابزارهای» تعریف‌شدهٔ سمت سرور عمل می‌کند، نه با SQL خام یا درخواست آزاد از مدل.
- مدل اختیار ترکیبی (انتخاب کاربر):
  - خواندن داده: خودکار.
  - تغییر نوشتنیِ کم‌خطر، تک‌رکوردی و غیرمالی: خودکار + ثبت در `audit_logs`.
  - تغییر مالی یا گروهی (مثل تغییر پورسانت) یا هر تغییری که چند رکورد را دست بزند: ابتدا «پیشنهاد/پیش‌نمایش»
    (تفاوت قدیم→جدید) به مدیر نشان داده می‌شود و فقط با تأیید مدیر اجرا و ثبت می‌شود.
- پاسخ‌ها و توضیحات دستیار فارسی باشد.
- کلید API فقط سمت سرور بماند و هرگز به مرورگر نرود.

## ۳. غیراهداف (نسخهٔ ۱)

- تغییر پورسانت سفارش‌های قبلی که مبلغشان قفل شده (فقط نرخ‌های پیش‌فرض/آینده تغییر می‌کند).
- دسترسی کاربران غیرمدیر.
- اجرای کد یا SQL آزاد یا دسترسی به همهٔ APIها.
- حافظهٔ بلندمدت بین نشست‌ها (تاریخچه فقط در همان صفحه/نشست مرورگر).
- عملیات مخرب مثل پاک‌سازی داده یا حذف.

## ۴. ضداهداف (شکست)

- اگر مدل بتواند بدون تأیید مدیر پورسانت را عوض کند یا داده‌ای را حذف کند، شکست است.
- اگر کلید API به کلاینت برود، شکست است.
- اگر خروجی مدل مستقیماً به SQL تبدیل شود، شکست است.

## ۵. محدودیت‌ها

- Node/Express موجود؛ بدون وابستگی npm جدید (از `fetch` سراسری Node استفاده می‌شود).
- GapGPT سازگار با OpenAI است: `POST {GAPGPT_BASE_URL}/chat/completions`، هدر `Authorization: Bearer <key>`،
  آرایهٔ `tools` با قالب OpenAI، پاسخ `tool_calls` و پیام‌های `role: "tool"`.
- متغیرهای محیطی: `GAPGPT_API_KEY` (الزامی برای فعال بودن)، `GAPGPT_MODEL` (قابل تنظیم)،
  `GAPGPT_BASE_URL` (پیش‌فرض `https://api.gapgpt.app/v1`).
- مهاجرت افزایشی `database/migrations/007_ai_assistant.sql`.
- مجوز `assistant.use`؛ نقش `admin` به‌طور ضمنی همهٔ مجوزها را دارد (پس فقط مدیر می‌بیند و استفاده می‌کند).

## ۶. رویکردها

1. **ابزارهای سمت سرور روی سرویس‌های موجود (انتخاب‌شده):** مدل فقط نام ابزار و آرگومان JSON را برمی‌گرداند؛
   سرور اعتبارسنجی و اجرا می‌کند (یا پیشنهاد می‌سازد). امن، قابل حسابرسی، بدون SQL خام.
2. **مدل SQL تولید کند:** انعطاف بیشتر، اما ریسک خطا/تزریق و برگشت‌ناپذیری؛ رد شد.
3. **پرامپت JSON بدون tool calling:** فقط اگر مدل tool calling نداشت؛ GapGPT پشتیبانی می‌کند، پس لازم نیست.

## ۷. طراحی

### ۷.۱ سرور

- `src/routes/assistant.js`:
  - `GET /api/assistant/status` → `{ configured, model }` (بدون کلید).
  - `POST /api/assistant/chat` (`authRequired` + `requirePerm("assistant.use")`) —
    ورودی `{ messages: [{ role: "user" | "assistant", content }] }`؛ خروجی `{ reply, proposals: [...] }`.
  - `POST /api/assistant/proposals/:id/apply` — اعمال پیشنهاد متعلق به همان کاربر و معتبر/منقضی‌نشده.
  - `POST /api/assistant/proposals/:id/cancel`.
- `src/assistant/llm.js`: فراخوانی GapGPT و حلقهٔ tool-calling (حداکثر ۶ دور)، timeout و خطاهای خوانا.
- `src/assistant/tools.js`: رجیستری ابزارها با `name`، `description` (فارسی)، `parameters` (JSON Schema)،
  `risk` (`read` | `low` | `confirm`) و `handler`.
- `src/assistant/service.js`: منطق پیشنهاد/اعمال/لغو و ثبت audit.
- `server.js`: `app.use(require("./src/routes/assistant"))`.

### ۷.۲ ابزارهای نسخهٔ ۱

| ابزار | نوع | رفتار |
|---|---|---|
| `list_order_types` | read | فهرست نوع‌های سفارش: شناسه، عنوان، `commission_percent`، `sla_hours`، فعال، و نرخ‌های کاربری (override) |
| `get_order_settings` | read | تنظیمات فعلی سفارش‌ها (مثل `unpaidGraceMinutes`) |
| `update_order_type_info` | low (خودکار) | ویرایش عنوان/توضیح/`sla_hours`/`sort_order` یک نوع سفارش؛ ثبت audit |
| `set_order_type_commission` | confirm | تعیین `commission_percent` یک نوع سفارش (۰ تا ۱۰۰) |
| `increase_all_commissions` | confirm | افزودن `delta` واحد درصد به `commission_percent` همهٔ نوع‌ها و همهٔ overrideهای غیرnull کاربران؛ محدود به بازهٔ ۰ تا ۱۰۰ |

- «افزایش نیم درصد» یعنی +۰٫۵ واحد درصد (percentage point) به هر نرخ؛ در پیش‌نمایش شفاف نشان داده می‌شود.
- پورسانت هر سفارش هنگام «انجام شد» این‌طور حساب می‌شود:
  اولویت با `order_type_users.commission_percent` (اگر برای آن کاربر/نوع مقدار داشته باشد)، وگرنه
  `order_types.commission_percent`. پس «همهٔ پورسانت‌ها» یعنی هر دو دسته نرخ.
- تغییر پورسانت فقط روی نرخ‌های پیش‌فرض/آینده اثر دارد؛ سفارش‌های «انجام‌شده» دست‌نخورده می‌مانند.
- همهٔ نوشتن‌ها محدود به فیلدهای مجاز با اعتبارسنجی سخت‌گیرانه (عدد، بازه، شناسهٔ موجود) هستند.

### ۷.۳ جریان تأیید

- وقتی مدل ابزار `confirm` را صدا می‌زند، سرور اجرا نمی‌کند؛ رکوردی در `assistant_proposals` می‌سازد
  (`user_id`، `tool`، `args_json`، `preview_json`، `status=pending`، `expires_at` حدود ۱۵ دقیقه) و به مدل
  نتیجهٔ «در انتظار تأیید مدیر» برمی‌گرداند.
- پاسخ `chat` شامل `proposals` با `id`، `title`، `summary` و `rows` (پیش‌نمایش قدیم→جدید) است.
- رابط کاربری کارت پیشنهاد را با دکمه‌های «تأیید و اعمال» و «لغو» نشان می‌دهد.
- `apply`: در یک تراکنش، اعتبارسنجی مجدد (وضعیت pending، مالک، انقضا)، اجرا، `audit` با
  `action = assistant_<tool>` و `details` شامل `proposalId`، سپس `status=applied` و `applied_at`.
- `cancel`: `status=cancelled`.
- پیشنهاد منقضی/تکراری/متعلق به کاربر دیگر → خطای ۴۰۰/۴۰۴.

### ۷.۴ داده

`database/migrations/007_ai_assistant.sql`:

```sql
CREATE TABLE IF NOT EXISTS assistant_proposals (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  tool VARCHAR(80) NOT NULL,
  args_json TEXT NULL,
  preview_json MEDIUMTEXT NULL,
  summary VARCHAR(500) NULL,
  status ENUM('pending','applied','cancelled','expired') NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  applied_at TIMESTAMP NULL,
  expires_at TIMESTAMP NULL,
  PRIMARY KEY (id),
  KEY idx_assistant_proposals_user_status (user_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

### ۷.۵ رابط کاربری

- `public/js/assistant.js` + آیتم ناوبری «دستیار» با `data-perm="assistant.use"` و آیکون SVG.
- صفحه: حباب‌های پیام (کاربر/دستیار)، ورودی چندخطی + دکمهٔ ارسال (Enter ارسال، Shift+Enter خط جدید)،
  حالت «در حال فکر…» و نمایش خطا.
- کارت پیشنهاد با جدول پیش/پس و دکمه‌های تأیید/لغو.
- تاریخچه در حافظهٔ همان صفحه؛ با خروج پاک می‌شود (نسخهٔ ۱).
- اگر `configured=false`: پیام راهنما برای تنظیم `GAPGPT_API_KEY`.

### ۷.۶ پرامپت سیستم

- فارسی؛ نقش «دستیار مدیر سیستم نتکده».
- قواعد: فقط با ابزارها عمل کن؛ داده از خود نساز؛ برای تغییر مالی/گروهی از ابزار تأییددار استفاده کن و در
  پاسخ بگو نیاز به تأیید مدیر دارد؛ پاسخ کوتاه و فارسی؛ کلید یا جزئیات محرمانه را فاش نکن.

### ۷.۷ امنیت

- مسیرها `authRequired` + `requirePerm("assistant.use")`.
- کلید فقط در سرور.
- محدودیت طول ورودی و تعداد پیام‌ها.
- ابزارها فقط توابع مجاز؛ هیچ SQL از مدل پذیرفته نمی‌شود.
- audit برای همهٔ نوشتن‌ها.

## ۸. آنچه به سازنده واگذار می‌شود

- نام دقیق مدل پیش‌فرض GapGPT (قابل تنظیم با env).
- جزئیات ظاهری چت (هماهنگ با تم فعلی).
- حداکثر دور tool-calling و timeout.
- متن دقیق پرامپت سیستم.
- تست‌ها (e2e برای ابزارها و جریان تأیید).
