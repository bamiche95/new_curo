-- Which webhook Brevo created for this CRM.
--
-- Brevo cannot list marketing webhooks: `GET /v3/webhooks` answers 400 on this account,
-- so the id returned by `POST /v3/webhooks` is the only handle the CRM has on its own
-- webhook. Storing it is what lets "register" update that webhook instead of leaving a
-- second one behind, and what lets the connection check ask Brevo whether it still
-- exists at this address.
ALTER TABLE `email_provider_configs` ADD COLUMN `webhook_id` int NULL DEFAULT NULL AFTER `webhook_token_hint`;
