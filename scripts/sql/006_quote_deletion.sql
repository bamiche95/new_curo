-- 006_quote_deletion.sql
--
-- Quote deletion: the two columns a "marked for delete" quote carries, and the log
-- that records every request, refusal and permanent delete.
--
-- Nobody but an administrator can destroy a quote. Any signed-in user may *ask*
-- for one to be removed, which stamps `delete_requested_at` / `delete_requested_by`
-- and hides the quote from every screen (the table, the customer's Quotes tab, the
-- dashboard's open-quote count and its own printable document) while an
-- administrator decides from /quotes/to-be-deleted:
--
--   * approve -- `DELETE FROM quotes`, which cascades into `quote_items` (the
--                irreversible step, administrators only)
--   * deny    -- clear the two columns, so the quote reappears everywhere
--
-- The hidden rule is exactly one predicate: `quotes.delete_requested_at IS NULL`.
--
-- `quote_deletion_log` records all three stages (`REQUESTED`, `REQUEST_DENIED`,
-- `DELETED`) with a snapshot of the quote, its customer and the line count. Like
-- `customer_deletion_log` it carries NO foreign keys, so a `DELETED` row outlives
-- the quote it describes and the user who did it.
--
-- This file is the single source of truth: scripts/migrate-quote-deletion.mjs reads
-- it and applies each statement idempotently (per-element guards), so it is safe to
-- run repeatedly and safe to paste manually.
--
-- Run against: curo_next_db
--
-- Note: the migration runner splits this file on the semicolon character and drops
-- the '--' lines, so no statement or comment below may contain a semicolon.

-- ---------------------------------------------------------------------------
-- 1) The mark-for-delete flag on a quote
--
--    `delete_requested_at` is both the flag and the timestamp the administrator
--    reviews against, and `delete_requested_by` names who asked. Both are NULL on
--    a live quote, which is what makes `IS NULL` the one and only hidden rule.
-- ---------------------------------------------------------------------------
ALTER TABLE `quotes` ADD COLUMN `delete_requested_at` datetime DEFAULT NULL AFTER `site_address`;
ALTER TABLE `quotes` ADD COLUMN `delete_requested_by` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `delete_requested_at`;
ALTER TABLE `quotes` ADD KEY `idx_quotes_delete_requested` (`delete_requested_at`);
ALTER TABLE `quotes` ADD CONSTRAINT `fk_quote_delete_requester` FOREIGN KEY (`delete_requested_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 2) The deletion log
--
--    One row per stage. `quote_id` is kept as a plain column (no FK) so the
--    permanent-delete record survives the quote, and `items` is the number of
--    `quote_items` rows that delete destroyed.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `quote_deletion_log` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `quote_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `action` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL,
  `quote_no` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `quote_name` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `customer_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `customer_name` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `items` int NOT NULL DEFAULT 0,
  `actor_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `actor_name` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_quote_deletion_log_quote` (`quote_id`),
  KEY `idx_quote_deletion_log_action` (`action`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
