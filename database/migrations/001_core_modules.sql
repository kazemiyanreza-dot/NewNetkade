-- Netkade - migration 001: core modules agreed in design sessions
-- Adds new tables/columns only. No existing table or data is dropped or rewritten.
-- Import once into the existing `Netkade` database (phpMyAdmin > Import).
-- Compatible with MySQL 8 / MariaDB 10.4+.
SET NAMES utf8mb4;
SET time_zone = '+03:30';

-- ---------------------------------------------------------------------------
-- 1) Persons: unified marketer / supplier / contractor entity (multi-role)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS persons (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  person_type ENUM('natural','legal') NOT NULL DEFAULT 'natural',
  full_name VARCHAR(190) NOT NULL,               -- natural: first+last, legal: company name
  representative_name VARCHAR(190) NULL,         -- legal person's representative
  phone VARCHAR(30) NULL,
  address VARCHAR(500) NULL,
  location VARCHAR(255) NULL,
  is_marketer TINYINT(1) NOT NULL DEFAULT 0,
  is_supplier TINYINT(1) NOT NULL DEFAULT 0,
  is_contractor TINYINT(1) NOT NULL DEFAULT 0,
  notes TEXT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_persons_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_persons_name (full_name),
  INDEX idx_persons_phone (phone)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 2) Tags (admin-definable, scoped per entity)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tags (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  scope ENUM('customer','project') NOT NULL,
  title VARCHAR(120) NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_tags_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE KEY uq_tags_scope_title (scope, title)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS customer_tags (
  customer_id BIGINT UNSIGNED NOT NULL,
  tag_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (customer_id, tag_id),
  CONSTRAINT fk_ct_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
  CONSTRAINT fk_ct_tag FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS project_tags (
  project_id BIGINT UNSIGNED NOT NULL,
  tag_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (project_id, tag_id),
  CONSTRAINT fk_pt_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_pt_tag FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 3) Permissions (global flags + per-record access)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS permissions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(80) NOT NULL UNIQUE,
  title VARCHAR(160) NOT NULL,
  section VARCHAR(60) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_permissions (
  user_id BIGINT UNSIGNED NOT NULL,
  permission_id BIGINT UNSIGNED NOT NULL,
  granted_by BIGINT UNSIGNED NULL,
  granted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, permission_id),
  CONSTRAINT fk_up_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_up_permission FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE,
  CONSTRAINT fk_up_grantor FOREIGN KEY (granted_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS record_access (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  entity_type ENUM('customer','project') NOT NULL,
  entity_id BIGINT UNSIGNED NOT NULL,
  granted_by BIGINT UNSIGNED NULL,
  granted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_record_access (user_id, entity_type, entity_id),
  CONSTRAINT fk_ra_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_ra_grantor FOREIGN KEY (granted_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO permissions (code, title, section) VALUES
  ('customers.view_all', 'مشاهده همه پرونده‌های مشتریان', 'customers'),
  ('customers.manage',   'ایجاد و ویرایش مشتریان', 'customers'),
  ('projects.view_all',  'مشاهده همه پروژه‌ها', 'projects'),
  ('projects.manage',    'ایجاد و ویرایش پروژه‌ها', 'projects'),
  ('finance.manage',     'ثبت اسناد مالی', 'finance'),
  ('inventory.manage',   'مدیریت انبار و کالا', 'inventory'),
  ('tasks.manage',       'ایجاد و ارجاع وظایف', 'tasks'),
  ('reports.view',       'مشاهده گزارش‌ها', 'reports');

-- ---------------------------------------------------------------------------
-- 4) Customers: lightweight identity fields (additive columns)
-- ---------------------------------------------------------------------------
ALTER TABLE customers
  ADD COLUMN customer_type ENUM('natural','legal') NOT NULL DEFAULT 'natural' AFTER id,
  ADD COLUMN company_name VARCHAR(190) NULL AFTER full_name,
  ADD COLUMN representative_name VARCHAR(190) NULL AFTER company_name,
  ADD COLUMN location VARCHAR(255) NULL AFTER address;

-- ---------------------------------------------------------------------------
-- 5) Projects: responsible person, archive, project team users
-- ---------------------------------------------------------------------------
ALTER TABLE projects
  ADD COLUMN code VARCHAR(60) NULL AFTER id,
  ADD COLUMN manager_id BIGINT UNSIGNED NULL AFTER status,
  ADD COLUMN archived_at TIMESTAMP NULL AFTER updated_at,
  ADD CONSTRAINT fk_projects_manager FOREIGN KEY (manager_id) REFERENCES users(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS project_users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  added_by BIGINT UNSIGNED NULL,
  added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_project_user (project_id, user_id),
  CONSTRAINT fk_pu_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_pu_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_pu_adder FOREIGN KEY (added_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS project_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  event_type VARCHAR(60) NOT NULL,       -- created, updated, status_changed, member_added, ...
  details JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ph_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_ph_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_ph_project (project_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 6) Units, products (goods/service), stock
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS units (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(60) NOT NULL UNIQUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO units (title) VALUES ('عدد'), ('متر'), ('بسته'), ('ساعت'), ('خدمت');

ALTER TABLE products
  ADD COLUMN product_type ENUM('good','service') NOT NULL DEFAULT 'good' AFTER name,
  ADD COLUMN unit_id BIGINT UNSIGNED NULL AFTER unit,
  ADD CONSTRAINT fk_products_unit FOREIGN KEY (unit_id) REFERENCES units(id) ON DELETE SET NULL;

ALTER TABLE stock_movements
  ADD COLUMN invoice_id BIGINT UNSIGNED NULL AFTER project_id,
  ADD COLUMN person_id BIGINT UNSIGNED NULL AFTER invoice_id,
  ADD COLUMN reference_type VARCHAR(40) NULL AFTER person_id,
  ADD INDEX idx_sm_invoice (invoice_id);

-- ---------------------------------------------------------------------------
-- 7) Invoices: proforma + sales invoice, items, discount
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invoices (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  doc_type ENUM('proforma','sales') NOT NULL DEFAULT 'proforma',
  number VARCHAR(60) NULL,
  customer_id BIGINT UNSIGNED NOT NULL,
  project_id BIGINT UNSIGNED NULL,
  status ENUM('draft','issued','converted','cancelled') NOT NULL DEFAULT 'draft',
  source_invoice_id BIGINT UNSIGNED NULL,        -- proforma that was converted
  subtotal DECIMAL(16,2) NOT NULL DEFAULT 0,
  discount DECIMAL(16,2) NOT NULL DEFAULT 0,
  total DECIMAL(16,2) NOT NULL DEFAULT 0,
  notes VARCHAR(500) NULL,
  invoice_date DATE NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_inv_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
  CONSTRAINT fk_inv_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE RESTRICT,
  CONSTRAINT fk_inv_source FOREIGN KEY (source_invoice_id) REFERENCES invoices(id) ON DELETE SET NULL,
  CONSTRAINT fk_inv_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_inv_customer (customer_id),
  INDEX idx_inv_project (project_id),
  INDEX idx_inv_date (invoice_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS invoice_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  invoice_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NULL,               -- null for free-text service lines
  description VARCHAR(300) NOT NULL,
  quantity DECIMAL(16,3) NOT NULL DEFAULT 1,
  unit_price DECIMAL(16,2) NOT NULL DEFAULT 0,
  discount DECIMAL(16,2) NOT NULL DEFAULT 0,
  line_total DECIMAL(16,2) NOT NULL DEFAULT 0,
  CONSTRAINT fk_ii_invoice FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
  CONSTRAINT fk_ii_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 8) Payments: receipts from customers + payments to persons (cheque aware)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  direction ENUM('in','out') NOT NULL,           -- in: received from customer, out: paid to person
  customer_id BIGINT UNSIGNED NULL,
  person_id BIGINT UNSIGNED NULL,
  project_id BIGINT UNSIGNED NULL,
  invoice_id BIGINT UNSIGNED NULL,
  amount DECIMAL(16,2) NOT NULL,
  method ENUM('cash','card_to_card','bank_deposit','cheque','online') NOT NULL DEFAULT 'cash',
  payment_date DATE NOT NULL,
  description VARCHAR(500) NULL,
  cheque_number VARCHAR(60) NULL,
  cheque_due_date DATE NULL,
  cheque_status ENUM('pending','cashed','returned') NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pay_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
  CONSTRAINT fk_pay_person FOREIGN KEY (person_id) REFERENCES persons(id) ON DELETE RESTRICT,
  CONSTRAINT fk_pay_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE RESTRICT,
  CONSTRAINT fk_pay_invoice FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE SET NULL,
  CONSTRAINT fk_pay_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_pay_customer (customer_id),
  INDEX idx_pay_person (person_id),
  INDEX idx_pay_project (project_id),
  INDEX idx_pay_date (payment_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 9) Tasks / inbox with time tracking and history
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tasks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(190) NOT NULL,
  description TEXT NULL,
  customer_id BIGINT UNSIGNED NULL,
  project_id BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NOT NULL,           -- referrer / reviewer
  assignee_id BIGINT UNSIGNED NOT NULL,          -- single assignee
  priority ENUM('low','normal','high','urgent') NOT NULL DEFAULT 'normal',
  due_date DATE NULL,
  status ENUM('new','waiting','in_progress','returned','done','cancelled') NOT NULL DEFAULT 'new',
  viewed_at TIMESTAMP NULL,
  started_at TIMESTAMP NULL,
  completed_at TIMESTAMP NULL,
  reviewed_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_task_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL,
  CONSTRAINT fk_task_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
  CONSTRAINT fk_task_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_task_assignee FOREIGN KEY (assignee_id) REFERENCES users(id) ON DELETE RESTRICT,
  INDEX idx_task_assignee (assignee_id, status),
  INDEX idx_task_project (project_id),
  INDEX idx_task_customer (customer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS task_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  event_type VARCHAR(60) NOT NULL,               -- created, viewed, status_changed, reopened, ...
  from_status VARCHAR(30) NULL,
  to_status VARCHAR(30) NULL,
  comment VARCHAR(1000) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_th_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  CONSTRAINT fk_th_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_th_task (task_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS task_time_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  viewed_at TIMESTAMP NULL,
  started_at TIMESTAMP NULL,
  ended_at TIMESTAMP NULL,
  duration_seconds BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ttl_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  CONSTRAINT fk_ttl_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_ttl_task (task_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
