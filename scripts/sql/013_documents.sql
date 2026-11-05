-- 013_documents.sql
--
-- Real document uploads: the three columns the stub `documents` table never had, an
-- expiry that carries an hour, and the administrator-only deletion the quotes already
-- use.
--
-- Until now `documents` existed but nothing ever wrote to it (the tab said "uploads
-- arrive in a later phase"). This file is what turns it into the feature:
--
--   * `original_name` keeps the file name the reader uploaded. The stored key stays a
--     uuid, so renaming a file on disk is a metadata write and never a move (and two
--     "invoice.pdf" uploads can never collide).
--   * `description` is the note that goes with the file — the other half of the
--     add/edit form.
--   * `document_expiry_date` becomes a DATETIME, because a certificate expiring at
--     16:00 is a different thing from one expiring at 09:00 on the same day. "Does not
--     expire" stays `NULL`, so every reader keeps its one rule.
--   * `delete_requested_at` / `delete_requested_by` are the mark-for-delete pair the
--     quotes already carry: anybody may *ask*, only an administrator may destroy, and
--     `/documents/to-be-deleted` is where the decision is made.
--
-- The hidden rule is exactly one predicate: `documents.delete_requested_at IS NULL`.
--
-- `document_deletion_log` records all three stages (`REQUESTED`, `REQUEST_DENIED`,
-- `DELETED`) with a snapshot of the document and its customer. Like
-- `quote_deletion_log` it carries NO foreign keys, so a `DELETED` row outlives the
-- document it describes and the user who did it — which matters more here than
-- anywhere else, because the file on disk goes with the row.
--
-- This file is the single source of truth: scripts/migrate-documents.mjs reads it and
-- applies each statement idempotently (per-element guards), so it is safe to run
-- repeatedly and safe to paste manually. `MODIFY COLUMN` is naturally idempotent —
-- applying the same type twice is a no-op — so the runner simply compares the current
-- column type before running it.
--
-- Run against: curo_next_db
--
-- Note: the migration runner splits this file on the semicolon character and drops
-- the '--' lines, so no statement or comment below may contain a semicolon.

-- ---------------------------------------------------------------------------
-- 1) The file the reader uploaded, and the note that goes with it
-- ---------------------------------------------------------------------------
ALTER TABLE `documents` ADD COLUMN `original_name` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `document_path`;
ALTER TABLE `documents` ADD COLUMN `description` text COLLATE utf8mb4_unicode_ci AFTER `title`;

-- ---------------------------------------------------------------------------
-- 2) Expiry gains an hour
--
--    DATE -> DATETIME. Any existing row becomes midnight on the day it already
--    held, so nothing that reads these columns changes meaning. `NULL` is still
--    "does not expire", which is what the dashboard's two counters and the expiry
--    pill test.
-- ---------------------------------------------------------------------------
ALTER TABLE `documents` MODIFY COLUMN `document_expiry_date` datetime DEFAULT NULL;

-- ---------------------------------------------------------------------------
-- 3) The mark-for-delete flag on a document
--
--    `delete_requested_at` is both the flag and the timestamp the administrator
--    reviews against, and `delete_requested_by` names who asked. Both are NULL on a
--    live document, which is what makes `IS NULL` the one and only hidden rule.
-- ---------------------------------------------------------------------------
ALTER TABLE `documents` ADD COLUMN `delete_requested_at` datetime DEFAULT NULL AFTER `document_expiry_date`;
ALTER TABLE `documents` ADD COLUMN `delete_requested_by` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `delete_requested_at`;
ALTER TABLE `documents` ADD KEY `idx_documents_delete_requested` (`delete_requested_at`);
ALTER TABLE `documents` ADD CONSTRAINT `fk_document_delete_requester` FOREIGN KEY (`delete_requested_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 4) The deletion log
--
--    One row per stage. `document_id` is kept as a plain column (no FK) so the
--    permanent-delete record survives the document, and `original_name` is the only
--    trace left of a file that no longer exists on disk.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `document_deletion_log` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `document_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `action` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL,
  `title` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `original_name` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `document_type` varchar(30) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `file_size` bigint DEFAULT NULL,
  `customer_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `customer_name` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `actor_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `actor_name` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_document_deletion_log_document` (`document_id`),
  KEY `idx_document_deletion_log_action` (`action`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
