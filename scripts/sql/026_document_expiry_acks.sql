-- 026_document_expiry_acks.sql
--
-- One person's answer to "this document is about to expire".
--
-- The reminder itself is stored nowhere: it is computed from `documents.document_expiry_date` on
-- every request, exactly the way the calendar's reminders are, so there is no backlog, no cursor
-- and nothing to catch up on. This table holds only the answers -- which is why it can be emptied
-- without breaking a screen: everybody is simply asked again.
--
--   * The key is `(document_id, user_id)`: one answer per person per document, so answering twice
--     is the same row rather than two, and two people at two keyboards answer separately. The id
--     is a surrogate only because the app's rows all carry one.
--   * `expiry_at` is the expiry the answer was given against, and it is the whole reason a renewed
--     document asks again: the feed only counts an answer whose `expiry_at` equals the document's
--     current `document_expiry_date`. Correct the expiry, and yesterday's acknowledge stops
--     matching by itself -- no cleanup job, and no second place holding the truth.
--   * `acknowledged_at` is "I have dealt with this". `snoozed_until` is "ask me tomorrow", a DATE
--     because the question is asked by the day. A snooze never writes `acknowledged_at`, so it can
--     never resurrect an answer somebody has already given.
--   * `created_at` is when the row was first written and outlives both answers: a row is reused by
--     the two `ON DUPLICATE KEY` halves, never recreated.
--
-- Foreign keys: an answer dies with its document and with the person it belongs to, which is what
-- makes deleting either one leave nothing behind to read.
--
-- This file is the single source of truth: scripts/migrate-document-expiry-acks.mjs reads it and
-- applies each statement idempotently, so it is safe to run repeatedly and safe to paste manually.
--
-- Run against: curo_next_db
--
-- Note: the migration runner splits this file on the semicolon character and drops the '--' lines,
-- so no statement or comment below may contain a semicolon.

-- ---------------------------------------------------------------------------
-- 1) The answers
--
--    `user_id` carries its own index because the feed asks the other question as well: not
--    "who answered this document" but "which documents has this person answered" -- and a
--    deleted account's rows are found by the same index when the cascade runs.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `document_expiry_acks` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `document_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `user_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `expiry_at` datetime NOT NULL,
  `acknowledged_at` datetime DEFAULT NULL,
  `snoozed_until` date DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_document_expiry_ack` (`document_id`,`user_id`),
  KEY `idx_document_expiry_acks_user` (`user_id`),
  CONSTRAINT `fk_document_expiry_ack_document` FOREIGN KEY (`document_id`) REFERENCES `documents` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_document_expiry_ack_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
