-- 011_email_campaign_stats_sync.sql
--
-- Where a pulled campaign report is kept.
--
-- Brevo normally pushes opens, clicks and bounces to the CRM's webhook. This CRM is on
-- the office network and cannot be reached from the internet, so nothing is pushed and
-- everything is pulled instead (see lib/email/campaign-reconcile.ts). One row per
-- campaign holds three things:
--
--   stats_json / stats_at   Brevo's own statistics.globalStats, and when it was read.
--                           The campaign page renders these, so a page view never calls
--                           Brevo and never shows a number this CRM invented.
--   state_hash              A hash of that report, so a scheduled run can stop after one
--                           request when nothing has moved since last time.
--   pending_processes       The export Brevo is still preparing, as [{ processId, type }].
--                           Persisted because the export is asynchronous: the run that
--                           asks for it is not the run that downloads it.
--   exported_at             When a recipient export was last downloaded. This is what paces
--                           the pull: Brevo's aggregate counters are not a reliable trigger
--                           (they read zero for a campaign its own export proves was
--                           delivered and opened), so a re-read is scheduled by time instead.
--
-- Applied by scripts/migrate-campaign-stats-sync.mjs (npm run db:migrate-campaign-stats),
-- which checks INFORMATION_SCHEMA before every statement, so this file is safe to run
-- repeatedly. The runner splits the file on the statement separator, so never put that
-- character inside a comment or a string literal.

CREATE TABLE IF NOT EXISTS `email_campaign_stat_sync` (
  `campaign_id` varchar(36) NOT NULL,
  `provider_campaign_id` bigint NOT NULL,
  `stats_json` json NULL,
  `stats_at` datetime NULL,
  `state_hash` char(64) NULL,
  `pending_processes` json NULL,
  `exported_at` datetime NULL,
  `last_run_at` datetime NULL,
  `last_error` varchar(500) NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`campaign_id`),
  KEY `email_campaign_stat_sync_provider` (`provider_campaign_id`),
  KEY `email_campaign_stat_sync_run` (`last_run_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `email_campaign_stat_sync` ADD COLUMN `exported_at` datetime NULL AFTER `pending_processes`;

