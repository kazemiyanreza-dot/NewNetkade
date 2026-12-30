-- 007) AI assistant: pending proposals (confirm-before-apply) + two permission modes.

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

INSERT IGNORE INTO permissions (code, title, section) VALUES
  ('assistant.use',    'دستیار هوشمند — گزارش و راهنمایی', 'assistant'),
  ('assistant.manage', 'دستیار هوشمند — اعمال تغییرات', 'assistant');
