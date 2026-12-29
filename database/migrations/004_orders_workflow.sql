-- Netkade - migration 004: orders workflow
-- WordPress/Gravity Forms bridge, per-expert queues, unpaid follow-up, problems/refunds, commissions.
-- Additive only: existing tables/rows are preserved.
SET NAMES utf8mb4;
SET time_zone = '+03:30';

-- 1) Permissions
INSERT IGNORE INTO permissions (code, title, section) VALUES
  ('orders.view',    'مشاهده سفارش‌ها و صف کارشناسان', 'orders'),
  ('orders.manage',  'پردازش سفارش‌ها (برداشتن، انجام، مشکل، پیگیری)', 'orders'),
  ('orders.finance', 'بررسی و ثبت استرداد وجه سفارش‌ها', 'orders'),
  ('orders.admin',   'مدیریت تنظیمات سفارش‌ها و اتصال وردپرس', 'orders');

-- 2) Customer identity field (filled automatically from successful site orders)
ALTER TABLE customers
  ADD COLUMN national_id VARCHAR(20) NULL AFTER phone,
  ADD INDEX idx_customers_national_id (national_id);

-- 3) Order types (service domains) + per-type default commission / SLA
CREATE TABLE IF NOT EXISTS order_types (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(160) NOT NULL,
  slug VARCHAR(80) NULL,
  description VARCHAR(500) NULL,
  commission_percent DECIMAL(6,2) NOT NULL DEFAULT 0,
  sla_hours INT UNSIGNED NULL,
  notify_paid TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_order_types_slug (slug),
  CONSTRAINT fk_ot_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO order_types (title, slug, description, commission_percent, sla_hours, notify_paid, sort_order) VALUES
  ('مشاوره و پیگیری خط رند تلفن ثابت', 'vanity_landline', 'سفارش‌های فرم مشاوره و پیگیری خرید خط رند تلفن ثابت (اصفهان)', 0, 24, 0, 1),
  ('فیبر نوری', 'fiber', 'درخواست‌های فیبر نوری', 0, NULL, 0, 2),
  ('اینترنت ADSL / VDSL', 'adsl_vdsl', 'درخواست‌های اینترنت خانگی و تجاری', 0, NULL, 0, 3),
  ('تلفن ثابت', 'landline', 'درخواست‌های تلفن ثابت', 0, NULL, 0, 4),
  ('سایر خدمات', 'other', 'سایر سفارش‌های سایت', 0, NULL, 0, 9);

-- 4) Which users (experts) can see/claim which order type (+ optional commission override)
CREATE TABLE IF NOT EXISTS order_type_users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_type_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  commission_percent DECIMAL(6,2) NULL,
  added_by BIGINT UNSIGNED NULL,
  added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_otu_type_user (order_type_id, user_id),
  CONSTRAINT fk_otu_type FOREIGN KEY (order_type_id) REFERENCES order_types(id) ON DELETE CASCADE,
  CONSTRAINT fk_otu_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_otu_adder FOREIGN KEY (added_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5) WordPress form -> order type mapping + field map (GF field IDs)
CREATE TABLE IF NOT EXISTS order_forms (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  form_id INT UNSIGNED NOT NULL,
  form_title VARCHAR(190) NULL,
  order_type_id BIGINT UNSIGNED NULL,
  field_map JSON NULL,
  field_meta JSON NULL,
  auto_detected TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  last_received_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_order_forms_form (form_id),
  CONSTRAINT fk_of_type FOREIGN KEY (order_type_id) REFERENCES order_types(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Known default mapping for the vanity landline landing form (GF form 46)
INSERT IGNORE INTO order_forms (form_id, form_title, order_type_id, field_map, auto_detected, is_active)
SELECT 46, 'مشاوره و پیگیری خرید خط رند تلفن ثابت', id,
  JSON_OBJECT('name', '1', 'phone', '2', 'national_id', '4', 'address', '5', 'latitude', '6.1', 'longitude', '6.2'),
  0, 1
FROM order_types WHERE slug = 'vanity_landline' LIMIT 1;

-- 6) Service orders (incoming site orders + full workflow state)
CREATE TABLE IF NOT EXISTS service_orders (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_type_id BIGINT UNSIGNED NULL,
  source ENUM('wordpress','manual') NOT NULL DEFAULT 'wordpress',
  source_site VARCHAR(190) NULL,
  external_key VARCHAR(190) NOT NULL,
  external_form_id INT UNSIGNED NULL,
  external_entry_id BIGINT UNSIGNED NULL,
  form_title VARCHAR(190) NULL,
  external_status VARCHAR(60) NULL,
  payment_status ENUM('unpaid','paid','refunded') NOT NULL DEFAULT 'unpaid',
  payment_method VARCHAR(60) NULL,
  transaction_id VARCHAR(120) NULL,
  amount DECIMAL(16,2) NOT NULL DEFAULT 0,
  currency VARCHAR(10) NOT NULL DEFAULT 'IRT',
  customer_id BIGINT UNSIGNED NULL,
  customer_name VARCHAR(190) NULL,
  customer_phone VARCHAR(30) NULL,
  customer_national_id VARCHAR(20) NULL,
  customer_address VARCHAR(500) NULL,
  latitude DECIMAL(10,7) NULL,
  longitude DECIMAL(10,7) NULL,
  fields_json JSON NULL,
  field_meta_json JSON NULL,
  status ENUM('unpaid_followup','new','claimed','in_progress','done','problem','refund_requested','refunded','cancelled') NOT NULL DEFAULT 'unpaid_followup',
  claimed_by BIGINT UNSIGNED NULL,
  claimed_at DATETIME NULL,
  started_at DATETIME NULL,
  completed_by BIGINT UNSIGNED NULL,
  completed_at DATETIME NULL,
  tracking_number VARCHAR(120) NULL,
  completion_note VARCHAR(1000) NULL,
  problem_reason VARCHAR(1000) NULL,
  problem_at DATETIME NULL,
  problem_by BIGINT UNSIGNED NULL,
  refund_amount DECIMAL(16,2) NULL,
  refund_note VARCHAR(1000) NULL,
  refund_requested_by BIGINT UNSIGNED NULL,
  refund_requested_at DATETIME NULL,
  refund_decided_by BIGINT UNSIGNED NULL,
  refund_decided_at DATETIME NULL,
  refund_decision_note VARCHAR(1000) NULL,
  refunded_at DATETIME NULL,
  refund_payment_id BIGINT UNSIGNED NULL,
  commission_percent DECIMAL(6,2) NOT NULL DEFAULT 0,
  commission_amount DECIMAL(16,2) NOT NULL DEFAULT 0,
  followup_status ENUM('pending','contacted','closed') NOT NULL DEFAULT 'pending',
  followup_count INT UNSIGNED NOT NULL DEFAULT 0,
  last_followup_at DATETIME NULL,
  auto_sms_at DATETIME NULL,
  sla_due_at DATETIME NULL,
  source_created_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_so_external_key (external_key),
  INDEX idx_so_type_status (order_type_id, status),
  INDEX idx_so_status (status, payment_status),
  INDEX idx_so_claimed (claimed_by, status),
  INDEX idx_so_phone (customer_phone),
  INDEX idx_so_completed (completed_at),
  INDEX idx_so_ext (external_form_id, external_entry_id),
  CONSTRAINT fk_so_type FOREIGN KEY (order_type_id) REFERENCES order_types(id) ON DELETE SET NULL,
  CONSTRAINT fk_so_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL,
  CONSTRAINT fk_so_claimer FOREIGN KEY (claimed_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_so_completer FOREIGN KEY (completed_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_so_problem_by FOREIGN KEY (problem_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_so_ref_req_by FOREIGN KEY (refund_requested_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_so_ref_dec_by FOREIGN KEY (refund_decided_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_so_ref_pay FOREIGN KEY (refund_payment_id) REFERENCES payments(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7) Order workflow history
CREATE TABLE IF NOT EXISTS order_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  event_type VARCHAR(60) NOT NULL,
  from_status VARCHAR(30) NULL,
  to_status VARCHAR(30) NULL,
  comment VARCHAR(1000) NULL,
  meta JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_oh_order FOREIGN KEY (order_id) REFERENCES service_orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_oh_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_oh_order (order_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8) Unpaid follow-up logs (mandatory call/SMS queue)
CREATE TABLE IF NOT EXISTS order_followups (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  method ENUM('call','sms','auto_sms','note') NOT NULL DEFAULT 'call',
  result VARCHAR(60) NULL,
  note VARCHAR(1000) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ofu_order FOREIGN KEY (order_id) REFERENCES service_orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_ofu_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_ofu_order (order_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9) SMS outbox / notification log
CREATE TABLE IF NOT EXISTS order_notifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT UNSIGNED NULL,
  phone VARCHAR(30) NOT NULL,
  event VARCHAR(60) NOT NULL,
  message VARCHAR(1000) NOT NULL,
  status ENUM('queued','sending','sent','failed','skipped') NOT NULL DEFAULT 'queued',
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  last_error VARCHAR(500) NULL,
  provider_message_id VARCHAR(120) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at DATETIME NULL,
  CONSTRAINT fk_on_order FOREIGN KEY (order_id) REFERENCES service_orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_on_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_on_status (status, id),
  INDEX idx_on_order (order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10) Simple key/value settings (bridge cursor, orders settings, ...)
CREATE TABLE IF NOT EXISTS app_settings (
  k VARCHAR(100) NOT NULL PRIMARY KEY,
  v MEDIUMTEXT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11) Bridge sync log (diagnostics without storing personal payloads)
CREATE TABLE IF NOT EXISTS bridge_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  direction ENUM('push','pull','ack','ping','system') NOT NULL,
  ref VARCHAR(190) NULL,
  ok TINYINT(1) NOT NULL DEFAULT 1,
  http_code SMALLINT NULL,
  message VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_bl_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12) Refund payment category
INSERT IGNORE INTO payment_categories (title, direction) VALUES ('استرداد وجه سفارش', 'out');
