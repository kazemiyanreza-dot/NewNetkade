-- Netkade - migration 002: marketer link, payment voiding, project messages/attachments, extra permissions
-- Additive only (new columns / tables / permission rows). No existing data is deleted.
SET NAMES utf8mb4;
SET time_zone = '+03:30';

-- 1) Marketer (person) attached to each customer file
ALTER TABLE customers
  ADD COLUMN marketer_id BIGINT UNSIGNED NULL AFTER representative_name,
  ADD CONSTRAINT fk_customers_marketer FOREIGN KEY (marketer_id) REFERENCES persons(id) ON DELETE SET NULL,
  ADD INDEX idx_customers_marketer (marketer_id);

-- 2) Voiding receipts / payments (ابطال پرداخت) while keeping the record for audit
ALTER TABLE payments
  ADD COLUMN voided_at TIMESTAMP NULL AFTER created_at,
  ADD COLUMN voided_by BIGINT UNSIGNED NULL AFTER voided_at,
  ADD CONSTRAINT fk_pay_voider FOREIGN KEY (voided_by) REFERENCES users(id) ON DELETE SET NULL;

-- 3) Project correspondence / chat with @mentions
CREATE TABLE IF NOT EXISTS project_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  body VARCHAR(2000) NOT NULL,
  mentions JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pmsg_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_pmsg_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_pmsg_project (project_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4) Project files / images stored in the database (kept small on purpose)
CREATE TABLE IF NOT EXISTS project_attachments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  title VARCHAR(190) NULL,
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(120) NULL,
  size_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  content LONGBLOB NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_patt_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_patt_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_patt_project (project_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5) Additional operational permissions
INSERT IGNORE INTO permissions (code, title, section) VALUES
  ('finance.view',      'مشاهده اسناد مالی و گردش حساب', 'finance'),
  ('inventory.view',    'مشاهده انبار و کالا', 'inventory'),
  ('tasks.view_all',    'مشاهده همه کارتابل‌ها', 'tasks'),
  ('users.manage',      'مدیریت کاربران و مجوزها', 'users'),
  ('persons.manage',    'مدیریت اشخاص و بازاریابان', 'persons'),
  ('tags.manage',       'مدیریت برچسب‌ها', 'tags');
