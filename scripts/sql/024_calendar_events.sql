-- 024_calendar_events.sql
--
-- The calendar: an event, the reminder leads chosen for it, and what each person said
-- about each one.
--
--   * `calendar_events` is one dated thing on the calendar, attached to a customer
--     (and optionally one of that customer's contacts). The date is a DATE, because a
--     birthday or a site visit is a day first and a time second: `start_time` is optional
--     and carries no timezone at all, which is deliberate — this is the office wall clock,
--     exactly like `documents.document_expiry_date` and its hour.
--     An event is private to whoever wrote it: `created_by` is what makes it visible, and
--     `025_calendar_event_shares.sql` is what lets its author widen that.
--   * `status` is `scheduled` or `done`. `completed_at` records when it was ticked off, and
--     a completed event keeps its date so the month it happened in still shows it.
--     Cancelling is a different thing from finishing, so a cancelled event is deleted: the
--     calendar is a plan, not a ledger, and its history lives in `customer_activity`.
--   * `calendar_event_reminders` holds the leads that fire for an event — 30, 14, 2 and 1
--     days before by default. A row exists only for a ticked lead, so a single one here or
--     there is expressible without four more boolean columns.
--   * `calendar_reminder_responses` is one person's answer to one event's one lead:
--     `acknowledged_at` (done with it, never show it again) or `snoozed_until` (ask again
--     tomorrow). The unique key is what makes both answers idempotent.
--
-- The reminder rule is a single predicate, and it needs no scheduler: a lead is outstanding
-- while `acknowledged_at IS NULL AND (snoozed_until IS NULL OR snoozed_until < CURDATE())`.
-- A snooze that lapses therefore brings the reminder back by itself — there is no job to
-- run and no state to repair, and the answer survives a server restart because it is a row.
--
-- Foreign keys: an event dies with its customer (a permanent customer delete already
-- cascades into everything else), keeps living without its contact or its author (both
-- `ON DELETE SET NULL`), and takes its leads and answers with it.
--
-- This file is the single source of truth: scripts/migrate-calendar.mjs reads it and
-- applies each statement idempotently, so it is safe to run repeatedly and safe to paste
-- manually.
--
-- Run against: curo_next_db
--
-- Note: the migration runner splits this file on the semicolon character and drops the
-- '--' lines, so no statement or comment below may contain a semicolon.

-- ---------------------------------------------------------------------------
-- 1) The event
--
--    `starts_on` is indexed together with `status`, because every read of this table is
--    "the scheduled events between two dates" — the month on screen, the dashboard's
--    coming-up card, and the reminder poll. `created_by` keeps its own index because it is
--    half of the visibility predicate ("my own events"), so it is read on every one of
--    those queries rather than only by the "created today" test.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `calendar_events` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `customer_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `contact_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `title` varchar(160) COLLATE utf8mb4_unicode_ci NOT NULL,
  `notes` text COLLATE utf8mb4_unicode_ci,
  `starts_on` date NOT NULL,
  `start_time` time DEFAULT NULL,
  `status` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'scheduled',
  `completed_at` datetime DEFAULT NULL,
  `created_by` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `updated_by` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_calendar_events_window` (`starts_on`,`status`),
  KEY `idx_calendar_events_customer` (`customer_id`),
  KEY `idx_calendar_events_contact` (`contact_id`),
  KEY `idx_calendar_events_creator` (`created_by`),
  CONSTRAINT `fk_calendar_event_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_calendar_event_contact` FOREIGN KEY (`contact_id`) REFERENCES `contacts` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_calendar_event_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_calendar_event_updater` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 2) Which leads fire for an event
--
--    One row per ticked lead. `lead_days` is smallint because "how many days before" is a
--    handful of choices, never a computation. The unique key makes writing the set twice
--    (a re-save, an edit) a no-op rather than a duplicate.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `calendar_event_reminders` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `event_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `lead_days` smallint unsigned NOT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_calendar_event_reminders` (`event_id`,`lead_days`),
  CONSTRAINT `fk_calendar_reminder_event` FOREIGN KEY (`event_id`) REFERENCES `calendar_events` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 3) What each person said
--
--    `acknowledged_at` outranks `snoozed_until`: a row with both set is finished with, and
--    every read tests the acknowledgement first. `snoozed_until` is a DATE and not a
--    DATETIME because the answer is "show me tomorrow", and the day is the unit the whole
--    feature runs on (`CURDATE()`), so nothing here can be an hour out.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `calendar_reminder_responses` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `event_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `user_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `lead_days` smallint unsigned NOT NULL,
  `acknowledged_at` datetime DEFAULT NULL,
  `snoozed_until` date DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_calendar_reminder_responses` (`event_id`,`user_id`,`lead_days`),
  KEY `idx_calendar_reminder_responses_user` (`user_id`,`acknowledged_at`),
  CONSTRAINT `fk_calendar_response_event` FOREIGN KEY (`event_id`) REFERENCES `calendar_events` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_calendar_response_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
