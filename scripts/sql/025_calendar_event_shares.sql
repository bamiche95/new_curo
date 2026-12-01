-- 025_calendar_event_shares.sql
--
-- Who else may see an event.
--
-- An event is private to the person who wrote it. That is the whole point of this table: the
-- calendar used to be shared, so an appointment about an account was on everybody's screen
-- whether or not it was theirs to see. Now the author sees their own events, an administrator
-- sees every event, and everybody else sees one only because the author put them here.
--
--   * One row per person an event is shared with. The primary key is `(event_id, user_id)`,
--     so sharing with the same colleague twice is the same row rather than two.
--   * The author is never written here. Being the author already means seeing it, and a row
--     saying so would have to be kept in step with `calendar_events.created_by` forever.
--     `lib/data/calendar.ts` drops the author from the submitted list for that reason.
--   * `shared_by` records who shared it, so "who told this person about my appointment" has an
--     answer. It is `ON DELETE SET NULL` like every other authorship column here: the share
--     outlives the account that made it.
--   * The reminders are untouched by all of this. `calendar_reminder_responses` is already one
--     row per person per lead, so a colleague who acknowledges an event keeps that answer when
--     the author un-shares it and shares it again — the answer is theirs, not the share's.
--
-- Foreign keys: a share dies with its event and with the person it names, which is what makes
-- deleting either one leave nothing behind to read.
--
-- This file is the single source of truth: scripts/migrate-calendar-shares.mjs reads it and
-- applies each statement idempotently, so it is safe to run repeatedly and safe to paste
-- manually.
--
-- Run against: curo_next_db
--
-- Note: the migration runner splits this file on the semicolon character and drops the
-- '--' lines, so no statement or comment below may contain a semicolon.

-- ---------------------------------------------------------------------------
-- 1) The share list
--
--    `user_id` carries its own index because every read of this table asks the other question:
--    not "who is this event shared with" but "which events are shared with me" — that is the
--    `EXISTS` in the calendar's visibility predicate, and it runs once per event in the window.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `calendar_event_shares` (
  `event_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `user_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `shared_by` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`event_id`,`user_id`),
  KEY `idx_calendar_event_shares_user` (`user_id`),
  KEY `idx_calendar_event_shares_sharer` (`shared_by`),
  CONSTRAINT `fk_calendar_share_event` FOREIGN KEY (`event_id`) REFERENCES `calendar_events` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_calendar_share_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_calendar_share_sharer` FOREIGN KEY (`shared_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
