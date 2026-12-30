-- Netkade - migration 006: orders pro features + contractor/supplier invoicing module
-- Additive only. Safe to run on the live database: nothing is dropped or rewritten.
--   * generic DB attachments (refund card-to-card receipts, finance vouchers, contractor docs)
--   * refund execution columns (finance operator performs the card-to-card transfer)
--   * reset-to-zero bookkeeping columns
--   * contractor/supplier portal: contractors, allowed items, invoices, items, history
SET NAMES utf8mb4;

-- ---------------------------------------------------------------------------
-- 1) Permissions for the contractor / supplier module
-- ---------------------------------------------------------------------------
INSERT IGNORE INTO permissions (code, title, section) VALUES
  ('contractors.view',   'مشاهده پیمانکاران، اقلام و فاکتورها', 'contractors'),
  ('contractors.manage', 'مدیریت پیمانکاران، اقلام مجاز و تأیید/پرداخت فاکتور', 'contractors'),
  ('contractor.portal',  'دسترسی پنل پیمانکار (صدور و پیگیری فاکتورهای خود)', 'contractors');

-- ---------------------------------------------------------------------------
-- 2) Generic in-database attachments (max 3 files, each <= 2MB, jpg/png/webp/pdf).
--    scope = 'order' | 'order_finance' | 'contractor_invoice' ; ref_id points at the row.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attachments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  scope VARCHAR(40) NOT NULL,
  ref_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(40) NOT NULL DEFAULT 'other',
  filename VARCHAR(190) NULL,
  mime VARCHAR(80) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL DEFAULT 0,
  content LONGBLOB NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_att_scope_ref (scope, ref_id),
  CONSTRAINT fk_att_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 3) Refund execution (the finance operator performs the actual card-to-card transfer)
-- ---------------------------------------------------------------------------
ALTER TABLE service_orders
  ADD COLUMN refund_executed_by BIGINT UNSIGNED NULL AFTER refund_decided_by,
  ADD COLUMN refund_executed_at DATETIME NULL AFTER refund_executed_by,
  ADD COLUMN refund_method VARCHAR(60) NULL AFTER refund_executed_at;

-- ---------------------------------------------------------------------------
-- 4) Reset-to-zero bookkeeping (manager returns a «انجام‌شده» order to the queue)
-- ---------------------------------------------------------------------------
ALTER TABLE service_orders
  ADD COLUMN reset_count INT UNSIGNED NOT NULL DEFAULT 0 AFTER commission_amount,
  ADD COLUMN last_reset_at DATETIME NULL AFTER reset_count;

-- ---------------------------------------------------------------------------
-- 5) Contractor / supplier portal
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS contractors (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NULL,               -- portal login account (users.id)
  person_id BIGINT UNSIGNED NULL,             -- identity / finance person (persons.id)
  title VARCHAR(190) NOT NULL,
  kind ENUM('services','goods','both') NOT NULL DEFAULT 'services',
  phone VARCHAR(30) NULL,
  national_id VARCHAR(20) NULL,
  address VARCHAR(500) NULL,
  notes VARCHAR(1000) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_contractor_user (user_id),
  INDEX idx_contractor_person (person_id),
  CONSTRAINT fk_contractor_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_contractor_person FOREIGN KEY (person_id) REFERENCES persons(id) ON DELETE SET NULL,
  CONSTRAINT fk_contractor_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Allowed items that a contractor may pick from (contractor_id NULL = allowed for every contractor).
CREATE TABLE IF NOT EXISTS contractor_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  contractor_id BIGINT UNSIGNED NULL,
  title VARCHAR(190) NOT NULL,
  kind ENUM('good','service') NOT NULL DEFAULT 'service',
  unit VARCHAR(30) NULL,
  default_price DECIMAL(16,2) NOT NULL DEFAULT 0,
  product_id BIGINT UNSIGNED NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_citem_contractor (contractor_id),
  CONSTRAINT fk_citem_contractor FOREIGN KEY (contractor_id) REFERENCES contractors(id) ON DELETE CASCADE,
  CONSTRAINT fk_citem_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
  CONSTRAINT fk_citem_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS contractor_invoices (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  contractor_id BIGINT UNSIGNED NOT NULL,
  number VARCHAR(60) NULL,
  kind ENUM('services','goods','mixed') NOT NULL DEFAULT 'services',
  status ENUM('draft','pending','approved','rejected','paid','cancelled') NOT NULL DEFAULT 'draft',
  title VARCHAR(190) NULL,
  notes VARCHAR(1000) NULL,
  subtotal DECIMAL(16,2) NOT NULL DEFAULT 0,
  total DECIMAL(16,2) NOT NULL DEFAULT 0,
  invoice_date DATE NULL,
  submitted_at DATETIME NULL,
  decided_by BIGINT UNSIGNED NULL,
  decided_at DATETIME NULL,
  decision_note VARCHAR(1000) NULL,
  paid_at DATETIME NULL,
  paid_by BIGINT UNSIGNED NULL,
  payment_id BIGINT UNSIGNED NULL,
  payment_note VARCHAR(500) NULL,
  warehouse_posted TINYINT(1) NOT NULL DEFAULT 0,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_cinv_contractor (contractor_id, status),
  INDEX idx_cinv_status (status, id),
  INDEX idx_cinv_date (invoice_date),
  CONSTRAINT fk_cinv_contractor FOREIGN KEY (contractor_id) REFERENCES contractors(id) ON DELETE CASCADE,
  CONSTRAINT fk_cinv_decider FOREIGN KEY (decided_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_cinv_payer FOREIGN KEY (paid_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_cinv_payment FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE SET NULL,
  CONSTRAINT fk_cinv_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS contractor_invoice_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  invoice_id BIGINT UNSIGNED NOT NULL,
  item_id BIGINT UNSIGNED NULL,
  title VARCHAR(190) NOT NULL,
  kind ENUM('good','service') NOT NULL DEFAULT 'service',
  unit VARCHAR(30) NULL,
  quantity DECIMAL(16,3) NOT NULL DEFAULT 1,
  unit_price DECIMAL(16,2) NOT NULL DEFAULT 0,
  line_total DECIMAL(16,2) NOT NULL DEFAULT 0,
  INDEX idx_ciitems_invoice (invoice_id),
  CONSTRAINT fk_ciitems_invoice FOREIGN KEY (invoice_id) REFERENCES contractor_invoices(id) ON DELETE CASCADE,
  CONSTRAINT fk_ciitems_item FOREIGN KEY (item_id) REFERENCES contractor_items(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS contractor_invoice_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  invoice_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  event_type VARCHAR(60) NOT NULL,
  from_status VARCHAR(30) NULL,
  to_status VARCHAR(30) NULL,
  comment VARCHAR(1000) NULL,
  meta JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_cih_invoice (invoice_id, id),
  CONSTRAINT fk_cih_invoice FOREIGN KEY (invoice_id) REFERENCES contractor_invoices(id) ON DELETE CASCADE,
  CONSTRAINT fk_cih_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6) Contractor payment category in the shared finance ledger (payments to contractors/suppliers).
INSERT IGNORE INTO payment_categories (title, direction) VALUES ('پرداخت به پیمانکار / تأمین‌کننده', 'out');

-- ---------------------------------------------------------------------------
-- 7) One-shot JSON data backups (e.g. before wiping order data). Nothing is ever deleted here.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS data_backups (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(60) NOT NULL,
  note VARCHAR(500) NULL,
  payload LONGTEXT NOT NULL,
  item_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_backup_kind (kind, id),
  CONSTRAINT fk_backup_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
