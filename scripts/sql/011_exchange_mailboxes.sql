-- 011_exchange_mailboxes.sql
--
-- The Exchange 2016 mailboxes the CRM may one day read or send through.
--
-- This migration is the foundation only: credentials are stored encrypted (see
-- lib/crypto/secret-box.ts) and the health check talks to EWS. Nothing here sends
-- mail, syncs folders or ingests replies yet.
--
-- Applied by scripts/migrate-exchange-mailboxes.mjs (npm run db:migrate-exchange).

CREATE TABLE IF NOT EXISTS `exchange_mailboxes` (
  `id` varchar(36) NOT NULL,
  `name` varchar(150) NOT NULL,
  `email` varchar(190) NOT NULL,
  `username` varchar(190) NOT NULL,
  `password_cipher` text NOT NULL,
  `password_hint` varchar(24) NULL,
  `ews_url` varchar(300) NOT NULL,
  `auth_type` varchar(20) NOT NULL DEFAULT 'basic',
  `verify_tls` tinyint(1) NOT NULL DEFAULT 1,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `last_checked_at` datetime NULL,
  `last_check_status` varchar(20) NULL,
  `last_check_message` varchar(500) NULL,
  `created_by` varchar(36) NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `exchange_mailboxes_email` (`email`),
  KEY `exchange_mailboxes_active` (`is_active`, `name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
