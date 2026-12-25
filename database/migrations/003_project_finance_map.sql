-- Netkade - migration 003: project central office + map coordinates, payment categories/accounts,
-- bulk purchase invoices. Additive only: existing rows/columns are preserved.
SET NAMES utf8mb4;

-- 1) Project attributes: central office (مرکز مخابراتی) and map coordinates
ALTER TABLE projects
  ADD COLUMN central_office VARCHAR(190) NULL AFTER location,
  ADD COLUMN latitude DECIMAL(10,7) NULL AFTER central_office,
  ADD COLUMN longitude DECIMAL(10,7) NULL AFTER latitude,
  ADD INDEX idx_projects_office (central_office);

-- 2) Cash / bank accounts used by payments
CREATE TABLE IF NOT EXISTS accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(120) NOT NULL,
  account_type ENUM('cash','bank','pos') NOT NULL DEFAULT 'cash',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_accounts_title (title),
  CONSTRAINT fk_accounts_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO accounts (title, account_type) VALUES
  ('صندوق', 'cash'),
  ('حساب بانکی', 'bank'),
  ('کارت‌خوان', 'pos');

-- 3) Payment categories (دریافتی/پرداختی)
CREATE TABLE IF NOT EXISTS payment_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(120) NOT NULL,
  direction ENUM('in','out','both') NOT NULL DEFAULT 'both',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_payment_categories_title (title),
  CONSTRAINT fk_pcat_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO payment_categories (title, direction) VALUES
  ('فروش و خدمات', 'in'),
  ('علی‌الحساب مشتری', 'in'),
  ('خرید کالا', 'out'),
  ('دستمزد پیمانکار', 'out'),
  ('حمل و نقل', 'out'),
  ('اجاره و قبوض', 'out'),
  ('هزینه بازاریابی', 'out'),
  ('سایر', 'both');

ALTER TABLE payments
  ADD COLUMN category_id BIGINT UNSIGNED NULL AFTER method,
  ADD COLUMN account_id BIGINT UNSIGNED NULL AFTER category_id,
  ADD CONSTRAINT fk_pay_category FOREIGN KEY (category_id) REFERENCES payment_categories(id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_pay_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL,
  ADD INDEX idx_pay_category (category_id),
  ADD INDEX idx_pay_account (account_id);

-- 4) Bulk purchase invoices (فاکتور خرید چندکالایی) + stock movements link
CREATE TABLE IF NOT EXISTS purchase_invoices (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  number VARCHAR(60) NULL,
  supplier_id BIGINT UNSIGNED NULL,
  invoice_date DATE NOT NULL,
  total DECIMAL(16,2) NOT NULL DEFAULT 0,
  notes VARCHAR(500) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pinv_supplier FOREIGN KEY (supplier_id) REFERENCES persons(id) ON DELETE SET NULL,
  CONSTRAINT fk_pinv_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_pinv_supplier (supplier_id),
  INDEX idx_pinv_date (invoice_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  purchase_invoice_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  quantity DECIMAL(14,3) NOT NULL,
  unit_price DECIMAL(16,2) NOT NULL DEFAULT 0,
  line_total DECIMAL(16,2) NOT NULL DEFAULT 0,
  CONSTRAINT fk_pitem_invoice FOREIGN KEY (purchase_invoice_id) REFERENCES purchase_invoices(id) ON DELETE CASCADE,
  CONSTRAINT fk_pitem_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  INDEX idx_pitem_invoice (purchase_invoice_id),
  INDEX idx_pitem_product (product_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE stock_movements
  ADD COLUMN purchase_id BIGINT UNSIGNED NULL AFTER invoice_id,
  ADD CONSTRAINT fk_sm_purchase FOREIGN KEY (purchase_id) REFERENCES purchase_invoices(id) ON DELETE SET NULL,
  ADD INDEX idx_sm_purchase (purchase_id);
