-- Netkade - migration 008: link contractor/supplier invoices to a project so the
-- approved invoice amount is counted in that project's cost summary.
-- Additive only. Safe to run on the live database: nothing is dropped or rewritten.
SET NAMES utf8mb4;

ALTER TABLE contractor_invoices
  ADD COLUMN project_id BIGINT UNSIGNED NULL AFTER contractor_id,
  ADD INDEX idx_cinv_project (project_id),
  ADD CONSTRAINT fk_cinv_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL;
