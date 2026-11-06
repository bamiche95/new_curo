-- 014_mail_sync.sql
--
-- Turns `exchange_mailboxes` from a credential record into a mail account this CRM can
-- actually read, and adds the tables that mirror what the server holds.
--
-- WHY IMAP AND NOT (ONLY) EWS
--
-- The EWS virtual directory on this server offers `Negotiate, NTLM` and no Basic auth
-- (see lib/email/exchange-ews.ts, which now says exactly that instead of blaming the
-- password), and reading other people's mail over EWS would need an AD group, a
-- management scope and an ApplicationImpersonation role assignment. IMAP4 is already
-- running on the same box with per-user credentials: the legacy vTiger install proves it
-- against this very server, with eleven accounts typed `IMAP4`/`ssl`, some logging in as
-- `rcm\jay` and some as `jay@recman.com`. So the CRM connects the same way it did before
-- it was replaced -- one password per mailbox, no server-side change at all -- and EWS
-- stays as the fallback for a site that would rather grant impersonation than store a
-- password.
--
-- WHAT CHANGES ON `exchange_mailboxes`
--
--   * `protocol` says how to reach the account: 'imap' or 'ews'. The default is 'ews'
--     only so that rows written before this migration keep their meaning. Every write
--     from the application names the protocol explicitly.
--   * `imap_*` and `smtp_*` are the endpoints. 993 and 587 are the Exchange defaults.
--     Port 587 must use STARTTLS: probing this server shows 465 answering a TLS
--     handshake in plaintext rather than implicit TLS.
--   * `sent_folder` is what a submitted message is APPENDed to, so what the CRM sends
--     appears in Outlook's own Sent Items. vTiger tracked the same value, and on this
--     server it is always 'Sent Items' (one account filed to 'Sent Items/INTRO TEMPLATE').
--   * `owner_user_id` and `visibility` decide who may read the mailbox: one person per
--     mailbox, private by default, shared only when granted explicitly. `users.email`
--     already exists, so "signed in" is enough to know which mailbox to show.
--   * `sync_*` is the mirror's health, beside the EWS `last_check_*` columns rather than
--     replacing them: the two protocols report different failures and both are read.
--
-- `ews_url` stays NOT NULL and an IMAP account stores '' there, because the migration
-- runner in scripts/lib/run-sql-migration.mjs compares a MODIFY by type name only and so
-- cannot relax a column to NULL. The column is read as "the EWS endpoint, or empty when
-- this account is not an EWS account".
--
-- THE MIRROR: THREE TABLES
--
--   * `mail_folders` -- one row per IMAP folder, and the sync watermark.
--     `uid_validity` + `uid_next` replace the timestamp vTiger used
--     (`vtiger_mailscanner_folders.lastscan`). A timestamp misses a message that arrives
--     carrying an older Date header, re-fetches on every run, and is silently wrong
--     after the server renumbers a folder. UIDVALIDITY detects exactly that renumbering
--     (a change means "forget what you have here and rescan") and UID is monotonic. This
--     is the single biggest correctness difference between this client and the one it
--     replaces.
--   * `mail_messages` -- the envelope of every message we know about. Bodies live in
--     `body_text` / `body_html` and stay NULL until somebody opens the message, so a list
--     stays cheap. Never `SELECT *` from this table: the two body columns are exactly what
--     a list must not read.
--   * `mail_attachments` -- the parts of a message that are files. `part_id` is the IMAP
--     bodystructure path ('2.1'), which is what a later download asks the server for.
--
-- No foreign keys, following this schema's convention (see 013_documents.sql): deleting a
-- mailbox must not cascade into a half-deleted conversation, and the application cleans
-- up explicitly and in order.
--
-- Applied by scripts/migrate-mail-sync.mjs (npm run db:migrate-mail).
--
-- None of the comments above may contain a semicolon: scripts/lib/run-sql-migration.mjs
-- splits the file on semicolons *before* it strips comment lines, so one semicolon in a
-- sentence glues the rest of that sentence to the statement that follows it and the
-- statement is then skipped as unrecognised.

ALTER TABLE `exchange_mailboxes` ADD COLUMN `protocol` varchar(20) NOT NULL DEFAULT 'ews' AFTER `username`;

ALTER TABLE `exchange_mailboxes` ADD COLUMN `imap_host` varchar(190) NULL AFTER `protocol`;

ALTER TABLE `exchange_mailboxes` ADD COLUMN `imap_port` smallint unsigned NOT NULL DEFAULT 993 AFTER `imap_host`;

ALTER TABLE `exchange_mailboxes` ADD COLUMN `imap_secure` tinyint(1) NOT NULL DEFAULT 1 AFTER `imap_port`;

ALTER TABLE `exchange_mailboxes` ADD COLUMN `smtp_host` varchar(190) NULL AFTER `imap_secure`;

ALTER TABLE `exchange_mailboxes` ADD COLUMN `smtp_port` smallint unsigned NOT NULL DEFAULT 587 AFTER `smtp_host`;

ALTER TABLE `exchange_mailboxes` ADD COLUMN `smtp_secure` tinyint(1) NOT NULL DEFAULT 0 AFTER `smtp_port`;

ALTER TABLE `exchange_mailboxes` ADD COLUMN `sent_folder` varchar(190) NULL AFTER `smtp_secure`;

ALTER TABLE `exchange_mailboxes` ADD COLUMN `owner_user_id` varchar(36) NULL AFTER `sent_folder`;

ALTER TABLE `exchange_mailboxes` ADD COLUMN `visibility` varchar(20) NOT NULL DEFAULT 'private' AFTER `owner_user_id`;

ALTER TABLE `exchange_mailboxes` ADD COLUMN `sync_enabled` tinyint(1) NOT NULL DEFAULT 1 AFTER `visibility`;

ALTER TABLE `exchange_mailboxes` ADD COLUMN `last_sync_at` datetime NULL AFTER `is_active`;

ALTER TABLE `exchange_mailboxes` ADD COLUMN `last_sync_status` varchar(20) NULL AFTER `last_sync_at`;

ALTER TABLE `exchange_mailboxes` ADD COLUMN `last_sync_error` varchar(500) NULL AFTER `last_sync_status`;

ALTER TABLE `exchange_mailboxes` ADD KEY `exchange_mailboxes_protocol` (`protocol`, `sync_enabled`);

ALTER TABLE `exchange_mailboxes` ADD KEY `exchange_mailboxes_owner` (`owner_user_id`, `visibility`);

CREATE TABLE IF NOT EXISTS `mail_folders` (
  `id` varchar(36) NOT NULL,
  `mailbox_id` varchar(36) NOT NULL,
  `path` varchar(255) NOT NULL,
  `name` varchar(190) NOT NULL,
  `delimiter` varchar(4) NULL,
  `special_use` varchar(20) NULL,
  `uid_validity` bigint unsigned NULL,
  `uid_next` bigint unsigned NULL,
  `highest_modseq` bigint unsigned NULL,
  `message_count` int unsigned NULL,
  `unread_count` int unsigned NULL,
  `sync_enabled` tinyint(1) NOT NULL DEFAULT 1,
  `last_synced_at` datetime NULL,
  `last_sync_error` varchar(500) NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `mail_folders_path` (`mailbox_id`, `path`),
  KEY `mail_folders_sync` (`mailbox_id`, `sync_enabled`),
  KEY `mail_folders_special` (`mailbox_id`, `special_use`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `mail_messages` (
  `id` varchar(36) NOT NULL,
  `mailbox_id` varchar(36) NOT NULL,
  `folder_id` varchar(36) NOT NULL,
  `uid` int unsigned NOT NULL,
  `message_id` varchar(255) NULL,
  `thread_key` varchar(255) NULL,
  `in_reply_to` varchar(255) NULL,
  `from_name` varchar(255) NULL,
  `from_email` varchar(320) NULL,
  `to_emails` text NULL,
  `cc_emails` text NULL,
  `subject` varchar(998) NULL,
  `snippet` varchar(500) NULL,
  `sent_at` datetime NULL,
  `internal_at` datetime NULL,
  `size_bytes` int unsigned NULL,
  `is_seen` tinyint(1) NOT NULL DEFAULT 0,
  `is_flagged` tinyint(1) NOT NULL DEFAULT 0,
  `is_draft` tinyint(1) NOT NULL DEFAULT 0,
  `has_attachments` tinyint(1) NOT NULL DEFAULT 0,
  `body_text` mediumtext NULL,
  `body_html` mediumtext NULL,
  `body_fetched_at` datetime NULL,
  `customer_id` varchar(36) NULL,
  `contact_id` varchar(36) NULL,
  `linked_by` varchar(36) NULL,
  `linked_at` datetime NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `mail_messages_uid` (`folder_id`, `uid`),
  KEY `mail_messages_list` (`folder_id`, `internal_at`),
  KEY `mail_messages_dedupe` (`mailbox_id`, `message_id`),
  KEY `mail_messages_thread` (`thread_key`),
  KEY `mail_messages_customer` (`customer_id`, `internal_at`),
  KEY `mail_messages_contact` (`contact_id`, `internal_at`),
  KEY `mail_messages_from` (`from_email`),
  KEY `mail_messages_unread` (`mailbox_id`, `is_seen`, `internal_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `mail_attachments` (
  `id` varchar(36) NOT NULL,
  `mail_message_id` varchar(36) NOT NULL,
  `part_id` varchar(20) NOT NULL,
  `filename` varchar(255) NULL,
  `content_type` varchar(190) NULL,
  `size_bytes` int unsigned NULL,
  `is_inline` tinyint(1) NOT NULL DEFAULT 0,
  `content_id` varchar(255) NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `mail_attachments_part` (`mail_message_id`, `part_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
