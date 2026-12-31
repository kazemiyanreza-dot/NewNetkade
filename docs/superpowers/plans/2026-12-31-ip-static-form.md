# IP Static Form (GF 24) OTP + Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (or subagent-driven-development) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add inline SMS OTP verification to the «آی‌پی ثابت» Gravity Form 24, redesign its UI in a custom WP plugin, keep ERP in sync, then remove the Voorodak login lock from `/ip-static/`.

**Architecture:** New WordPress plugin `netkade-ip-static` (repo: `NewNetkade/wordpress/netkade-ip-static/`): (1) a versioned migration using `GFAPI` restructures form 24 (removes old code-verification page, moves mobile field 18 to page 1, adds OTP code field 45 + hidden token field 46), (2) SMS.ir OTP AJAX endpoints + HMAC token copied from the proven `netkade-vanity-landing` pattern, (3) GF validation hooks (`gform_validation_24`, `gform_pre_submission_24`, field validation filters), (4) CSS/JS shell that restyles the form into a 4-step wizard and injects the inline OTP widget; on successful verify it auto-advances the GF page (or submits on last page). ERP form 24 field map/labels are updated via ERP admin API; the login lock meta `_lock_voorodak` is deleted from page 29820 after verification.

**Tech Stack:** WordPress 7.2 / PHP 8.3, Gravity Forms 2.10.5, SMS.ir verify API (template 890051, param `OTP`), Zibal (unchanged), vanilla JS/CSS, ERP Node/Express admin API.

**Spec:** `NewNetkade/docs/superpowers/specs/2026-12-31-ip-static-form-design.md`

## Global Constraints

- Reply to the user in Persian; never print secrets/API keys/tokens.
- No new composer/npm dependencies; plugin uses only WP/GF APIs.
- Existing field IDs kept for ERP mapping: 7 name, 18 mobile, 19 national ID, 23 province, 13 phone, 43 fee product, 20 total. Removed: 35, 36, 37, 40, 41, 44.
- New GF fields: 45 «کد تأیید پیامکی» (text, required, page 1), 46 «توکن تأیید موبایل» (hidden, page 1); `nextFieldId` = 47.
- OTP: 6 digits, TTL 120s, cooldown 60s, max 5 attempts, IP 15/hour, phone 5/hour, verify IP 60/15min, lock 10min; token TTL 3600s signed with `wp_salt('auth')`; token removed from entry before save.
- After successful verification the form advances to the next GF page, or submits if there is no next page.
- Zibal payment config, fee product 43 (198,000 Tomans), commission formula (1.5% ERP type 10) unchanged.
- Design tokens: bg `#F0F3FF`, surface `#FFFFFF`, brand `#1A80FF`, ink `#0B1B33`, amber accent `#FFC531`, muted `#5B6B84`; font Vazirmatn; inputs ≥16px; hover only in `(hover:hover) and (pointer:fine)`; no zoom disabling.
- Login lock removed only from page 29820 (`/ip-static/`); `/register-sabet/` untouched.

## Review Focus

- Submitting the form with a missing/forged/expired token or a phone different from the verified one must be rejected server-side, not only in JS.
- Persian/Arabic digits and `+98`/`0098`/spaces entered in the mobile field must normalize to `09xxxxxxxxx` identically for send, verify, token binding and ERP phone mapping.
- Returning from page 2 to page 1 and changing the mobile number must invalidate the previous verification state (JS + token mismatch).
- OTP SMS rate limits (cooldown/attempts/hourly) must respond with clear Persian messages and correct `retry_after` without fatally erroring.
- Removing field 40 must not leave ERP orders mapped to a missing field (`customer_label` must point to field 7) or break the existing field map.

---

### Task 1: Plugin scaffold + form 24 migration

**Files:**
- Create: `NewNetkade/wordpress/netkade-ip-static/netkade-ip-static.php`
- Create locally: `docs` notes (backup of original form JSON stored in WP option `nk_ip_form_backup_v1`)

**Interfaces:**
- `NK_IP_Static::init()`, const `FORM_ID = 24`, `VERSION = '1.0.0'`, `FORM_SCHEMA_VERSION = '2026-12-31-1'`.
- `NK_IP_Static::maybe_migrate_form()` — runs once when `get_option('nk_ip_form_schema') !== FORM_SCHEMA_VERSION`; stores backup `update_option('nk_ip_form_backup_v1', $form)` (autoload false), transforms and calls `GFAPI::update_form( $form )` (fallback `GFAPI::update_form($form, self::FORM_ID)`), then saves schema version.

- [ ] **Step 1: Inspect live form 24 field payloads** (HTML fields 22/26/27/29/42 content, fields 18/43/20/page fields) via WP admin form editor config (`gform_admin_config.admin_save_form.data.form`).
- [ ] **Step 2: Write plugin scaffold** with migration: remove fields 35,36,37,40,41,44; strip conditional logic referencing removed IDs; remove conditionalLogic from page fields 34,6,10; move field 18 to page 1; insert field 45 (text, required, label «کد تأیید پیامکی», cssClass `nk-otp-code`) and field 46 (hidden, label «توکن تأیید موبایل», cssClass `nk-otp-token`, `visibility: hidden`? GF hidden type) after 18; rewrite HTML fields 22/26/27/42 to clean semantic HTML (keep meaning), keep field 29 terms text content (clean inline styles only); set `nextFieldId=47`; set button text if needed.
- [ ] **Step 3: Deploy plugin to live WP** (zip upload from «افزودن افزونه → بارگذاری افزونه» or plugin install via admin) and activate.
- [ ] **Step 4: Verify migration** — fetch form 24 via `GFAPI`/admin config: fields order `[18,45,46,34,23,1,29,30,5,22,6,7,13,19,9,14,26,28,10,42,43,20]`; backup option exists; form renders on `/ip-static/` while logged in; Zibal payment button still present.
- [ ] **Step 5: Commit** plugin scaffold + migration.

### Task 2: OTP backend (AJAX + token + validation hooks)

**Files:**
- Modify: `NewNetkade/wordpress/netkade-ip-static/netkade-ip-static.php`
- Create: `NewNetkade/wordpress/netkade-ip-static/includes/class-otp.php` (or keep single class; prefer split: `class-nk-ip-otp.php`)

**Interfaces:**
- AJAX actions `nk_ip_otp_send`, `nk_ip_otp_verify` (POST `phone`, `code`); JSON responses `{success, data:{message, cooldown, expires, masked}}` / `{success, data:{message, token, phone, expires_in}}`.
- `NK_IP_OTP::send_otp_sms( string $phone, string $code ): array` using option `smsir_settings` API key, template 890051, param `OTP`.
- `NK_IP_OTP::verify_token( string $token, string $phone ): bool`.
- Filters: `gform_field_validation_24_18`, `_24_19`, `_24_13`, `_24_45`; `gform_validation_24`; action `gform_pre_submission_24`.

- [ ] **Step 1: Port OTP send/verify endpoints** from `netkade-vanity-landing` with `nk_ip_` transient prefixes and 6-digit codes; include rate limits and Persian messages.
- [ ] **Step 2: Port token helpers + phone/digit normalizers + national ID validator + validation hooks**: field 18 regex `/^09\d{9}$/`, field 19 national-ID checksum, field 13 phone digits, field 45 `/^\d{6}$/`; `gform_validation_24` checks hidden token (field 46) against normalized field 18 and adds error on field 45 if invalid; `gform_pre_submission_24` normalizes posted values and `unset($_POST['input_46'])` (and input_45? keep code? code is single-use; better unset 45 and 46 from entry: remove both).
- [ ] **Step 3: Server-side test via HTTP (real OTP to user's phone)** — send code, wrong code attempts, verify; forged token submission rejected (direct POST to GF form endpoint or via validation unit harness).
- [ ] **Step 4: Commit.**

### Task 3: Frontend redesign + inline OTP widget

**Files:**
- Create: `NewNetkade/wordpress/netkade-ip-static/assets/ip-static.css`
- Create: `NewNetkade/wordpress/netkade-ip-static/assets/ip-static.js`
- Modify: `NewNetkade/wordpress/netkade-ip-static/netkade-ip-static.php` (enqueue on `is_page(29820)` / slug `ip-static`, `wp_localize_script` config)

**Interfaces:**
- `NK_IP_Static::enqueue_assets()` — only on page 29820 or slug `ip-static`; handles `nk_ip_assets`.
- JS config: `{ ajaxUrl, formId: 24, fields: { phone: 18, code: 45, token: 46 }, actions: { send, verify }, nonce: '' }`.
- DOM: wraps `#gform_wrapper_24` in `.nk-ip-shell`, injects trust strip + step header, OTP widget next to field 18 (send button + countdown), verify button near field 45, verified chip; on verify success sets field 46 token, clears on phone change, auto-advances via next-page button or submits if no next page; re-inits on `gform_post_render`; intercepts Next on page 1 when not verified.

- [ ] **Step 1: Write CSS** (tokens, card, 4-step progress, radio card choices, inputs, upload, payment summary, OTP row, states, responsive/mobile rules).
- [ ] **Step 2: Write JS** (OTP send/verify, countdown, error/loading states, token fill/clear, auto-advance, GF AJAX re-render hook, accessibility aria-live).
- [ ] **Step 3: Deploy + live functional test** with real mobile (send->verify->auto next), wrong code, resend cooldown, back-navigation/phone change invalidation, completion to Zibal gateway (no real charge unless user approves).
- [ ] **Step 4: Responsive/visual check** at 375px and desktop (screenshots), check console errors.
- [ ] **Step 5: Commit.**

### Task 4: ERP sync

**Files:**
- No ERP code change expected unless field_meta sync missing; use ERP admin API `PUT /api/orders/admin/forms/24` with `fieldMap` `{name:"7", phone:"18", province:"23", national_id:"19", customer_label:"7"}` and `fieldLabels`/`fieldMeta` from new form; verify via GET `/api/orders/admin/settings` and a test/new order detail.

- [ ] **Step 1: Update ERP form 24 config** via API; verify `field_map` and labels.
- [ ] **Step 2: Verify ingest** — ensure next paid order maps name/phone/national_id/province and shows new fields; check bridge status no errors.
- [ ] **Step 3: Commit any ERP code/doc change.**

### Task 5: Remove login gate + final checks

- [ ] **Step 1: Delete `_lock_voorodak` meta from page 29820** using MCP `update_post_meta` with `value: null`.
- [ ] **Step 2: Verify guest access**: `curl -I https://2020i.ir/ip-static/` returns 200, page contains form 24; browser without admin cookies loads page + OTP works; `/register-sabet/` still 302; SEO title/meta intact.
- [ ] **Task 3 notes + git commits pushed.**

## Self-Review notes

- Spec section coverage: §2 findings → Task 1; §4 form structure → Task 1; §5 OTP → Task 2; §6 design → Task 3; §7 ERP → Task 4; §8 lock removal → Task 5; §9 tests → Tasks 2–5.
- Type consistency: field IDs 18/45/46 used consistently across migration, validation, JS config, ERP map.
- Review Focus items each mapped: forged token (Task 2 Step 2), digit normalization (Task 2 Step 2), phone-change invalidation (Task 3 Step 3), rate limits (Task 2 Step 1/3), ERP customer_label (Task 4).
