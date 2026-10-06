-- Per-user saved reports for the report builder (/reports).
--
-- Mirrors `user_saved_views` (the customer/contact tables' saved views) so the two
-- features behave the same: a report belongs to the user who saved it, a name is
-- unique per user and entity, and deleting a user takes their reports with them.
-- `config` is the report itself — columns, filters, grouping, measures, sort — as
-- JSON, exactly what `stateToSavedReportConfig` writes, so no schema change is needed
-- when the builder learns a new operator or field.
CREATE TABLE IF NOT EXISTS `user_saved_reports` (
  `id` varchar(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `user_id` varchar(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `entity` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `name` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `config` json DEFAULT NULL,
  `is_default` tinyint(1) NOT NULL DEFAULT '0',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_user_saved_reports_name` (`user_id`,`entity`,`name`),
  KEY `idx_user_saved_reports_user` (`user_id`,`entity`),
  CONSTRAINT `fk_saved_report_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
