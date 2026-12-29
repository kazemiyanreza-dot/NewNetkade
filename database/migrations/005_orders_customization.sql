-- Netkade - migration 005: orders customization
-- Per-form field label overrides, province + customer label fields, order-type icon (map),
-- and richer field mapping (province / customer_label). Additive only.
SET NAMES utf8mb4;

-- 1) Order type display icon (used on the requests map and in lists)
ALTER TABLE order_types
  ADD COLUMN icon VARCHAR(20) NULL AFTER slug;

-- 2) Per-form editable field labels (override what the bridge auto-detected)
ALTER TABLE order_forms
  ADD COLUMN field_labels JSON NULL AFTER field_meta;

-- 3) Order: province + customer display label (from a chosen form field)
ALTER TABLE service_orders
  ADD COLUMN customer_label VARCHAR(190) NULL AFTER customer_name,
  ADD COLUMN province VARCHAR(60) NULL AFTER customer_address,
  ADD INDEX idx_so_province (province),
  ADD INDEX idx_so_geo (latitude, longitude);

-- 4) Friendly default icons for the seeded order types
UPDATE order_types SET icon = '⭐'  WHERE slug = 'vanity_landline' AND (icon IS NULL OR icon = '');
UPDATE order_types SET icon = '🛰️' WHERE slug = 'fiber'           AND (icon IS NULL OR icon = '');
UPDATE order_types SET icon = '📶' WHERE slug = 'adsl_vdsl'        AND (icon IS NULL OR icon = '');
UPDATE order_types SET icon = '☎️' WHERE slug = 'landline'         AND (icon IS NULL OR icon = '');
UPDATE order_types SET icon = '📍' WHERE slug = 'other'            AND (icon IS NULL OR icon = '');

-- 5) Keep site (online order) customers separate from the accounting customer list.
--    Manual customers (projects, fiber, invoicing) keep source='manual'; customers created
--    automatically from paid website orders are tagged source='site' and are shown only in
--    the dedicated «مشتریان سایت» section of the orders module.
ALTER TABLE customers
  ADD COLUMN source VARCHAR(20) NOT NULL DEFAULT 'manual' AFTER customer_type,
  ADD INDEX idx_customers_source (source);

UPDATE customers SET source = 'site'
  WHERE source = 'manual' AND notes LIKE 'ایجاد خودکار از سفارش سایت%';

-- 6) Isolated finance ledger for SITE orders. Refunds (and any manual site money movement)
--    are recorded here only, so the site's finances never mix with the fiber project
--    accounting (the shared `payments` / payment_categories / accounts stay untouched).
CREATE TABLE IF NOT EXISTS order_finance (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT UNSIGNED NULL,
  customer_id BIGINT UNSIGNED NULL,
  direction ENUM('in','out') NOT NULL,
  amount DECIMAL(16,2) NOT NULL,
  method ENUM('cash','card_to_card','bank_deposit','online','cheque') NOT NULL DEFAULT 'cash',
  category VARCHAR(120) NULL,
  description VARCHAR(500) NULL,
  occurred_on DATE NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_of_order (order_id),
  INDEX idx_of_customer (customer_id),
  INDEX idx_of_occurred (occurred_on),
  CONSTRAINT fk_of_order FOREIGN KEY (order_id) REFERENCES service_orders(id) ON DELETE SET NULL,
  CONSTRAINT fk_of_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7) Refund receipts now point at the site ledger instead of the shared payments table.
ALTER TABLE service_orders
  ADD COLUMN refund_finance_id BIGINT UNSIGNED NULL AFTER refund_payment_id,
  ADD INDEX idx_so_refund_finance (refund_finance_id);

