-- 010_email_campaigns.sql
--
-- The marketing-campaign tables: the Brevo connection, a campaign and its frozen
-- audience, the per-address consent list, and the delivery events a webhook writes.
--
-- Applied by scripts/migrate-email-campaigns.mjs (npm run db:migrate-campaigns),
-- which checks INFORMATION_SCHEMA before every statement, so this file is safe to
-- run repeatedly. The runner splits this file on the statement separator, so never
-- put that character inside a comment or a string literal — it would end a statement
-- in the middle of a sentence.
--
-- Identifiers are application-supplied uuids (varchar(36)), timestamps are supplied
-- by the application (datetime), matching every other table in this schema.

CREATE TABLE IF NOT EXISTS `email_provider_configs` (
  `id` varchar(36) NOT NULL,
  `provider` varchar(30) NOT NULL,
  `api_key_cipher` text NULL,
  `api_key_hint` varchar(24) NULL,
  `sender_name` varchar(150) NOT NULL DEFAULT '',
  `sender_email` varchar(190) NOT NULL DEFAULT '',
  `reply_to_email` varchar(190) NULL,
  `list_folder_id` int NULL,
  `list_retention_days` int NOT NULL DEFAULT 30,
  `consent_policy` varchar(20) NOT NULL DEFAULT 'opt_out',
  `daily_limit` int NOT NULL DEFAULT 300,
  `webhook_token_cipher` text NULL,
  `webhook_token_hint` varchar(24) NULL,
  `test_recipient` varchar(190) NULL,
  `last_checked_at` datetime NULL,
  `last_check_status` varchar(20) NULL,
  `last_check_message` varchar(500) NULL,
  `updated_by` varchar(36) NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `email_provider_configs_provider` (`provider`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `email_campaigns` (
  `id` varchar(36) NOT NULL,
  `name` varchar(150) NOT NULL,
  `subject` varchar(200) NOT NULL,
  `preheader` varchar(200) NULL,
  `html_body` mediumtext NOT NULL,
  `text_body` mediumtext NULL,
  `report_name` varchar(200) NULL,
  `report_config` json NULL,
  `provider` varchar(30) NOT NULL DEFAULT 'brevo',
  `provider_list_id` int NULL,
  `provider_campaign_id` bigint NULL,
  `provider_list_name` varchar(200) NULL,
  `status` varchar(20) NOT NULL DEFAULT 'draft',
  `recipient_count` int NOT NULL DEFAULT 0,
  `sendable_count` int NOT NULL DEFAULT 0,
  `skipped_count` int NOT NULL DEFAULT 0,
  `failed_reason` varchar(500) NULL,
  `step_started_at` datetime NULL,
  `list_expires_at` datetime NULL,
  `list_pruned_at` datetime NULL,
  `scheduled_for` datetime NULL,
  `sent_at` datetime NULL,
  `created_by` varchar(36) NOT NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  KEY `email_campaigns_status_created` (`status`, `created_at`),
  KEY `email_campaigns_created_by` (`created_by`, `created_at`),
  KEY `email_campaigns_list_expiry` (`list_expires_at`),
  KEY `email_campaigns_provider_campaign` (`provider_campaign_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `email_campaign_recipients` (
  `id` varchar(36) NOT NULL,
  `campaign_id` varchar(36) NOT NULL,
  `email` varchar(190) NOT NULL,
  `name` varchar(190) NULL,
  `customer_id` varchar(36) NULL,
  `contact_id` varchar(36) NULL,
  `status` varchar(20) NOT NULL DEFAULT 'queued',
  `skip_reason` varchar(30) NULL,
  `provider_contact_id` varchar(64) NULL,
  `last_event` varchar(30) NULL,
  `last_event_at` datetime NULL,
  `delivered_at` datetime NULL,
  `opened_at` datetime NULL,
  `clicked_at` datetime NULL,
  `bounced_at` datetime NULL,
  `unsubscribed_at` datetime NULL,
  `open_count` int NOT NULL DEFAULT 0,
  `click_count` int NOT NULL DEFAULT 0,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `email_campaign_recipients_campaign_email` (`campaign_id`, `email`),
  KEY `email_campaign_recipients_customer` (`customer_id`, `campaign_id`),
  KEY `email_campaign_recipients_contact` (`contact_id`, `campaign_id`),
  KEY `email_campaign_recipients_status` (`campaign_id`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `email_marketing_subscriptions` (
  `id` varchar(36) NOT NULL,
  `email` varchar(190) NOT NULL,
  `status` varchar(20) NOT NULL DEFAULT 'subscribed',
  `reason` varchar(100) NULL,
  `source` varchar(30) NOT NULL DEFAULT 'crm',
  `campaign_id` varchar(36) NULL,
  `provider_event_id` varchar(64) NULL,
  `unsubscribed_at` datetime NULL,
  `resubscribed_at` datetime NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `email_marketing_subscriptions_email` (`email`),
  KEY `email_marketing_subscriptions_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `email_campaign_events` (
  `id` varchar(36) NOT NULL,
  `campaign_id` varchar(36) NULL,
  `recipient_email` varchar(190) NOT NULL,
  `event` varchar(40) NOT NULL,
  `message_id` varchar(200) NULL,
  `provider_event_at` datetime NULL,
  `payload` json NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  KEY `email_campaign_events_campaign` (`campaign_id`, `recipient_email`, `created_at`),
  KEY `email_campaign_events_email` (`recipient_email`, `created_at`),
  KEY `email_campaign_events_event` (`event`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `email_webhook_events` (
  `id` varchar(36) NOT NULL,
  `provider` varchar(30) NOT NULL,
  `body_hash` char(64) NOT NULL,
  `event_count` int NOT NULL DEFAULT 0,
  `matched_count` int NOT NULL DEFAULT 0,
  `received_at` datetime NOT NULL,
  `error` varchar(500) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `email_webhook_events_body_hash` (`body_hash`),
  KEY `email_webhook_events_received` (`received_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
